import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHtml, verdictControls } from "../../src/reporting/html.ts";
import type { ReviewData } from "../../src/reporting/review-data.ts";
import { REVIEW_SCRIPT } from "../../src/reporting/review-script.ts";
import { pendingVerdicts } from "../../src/reporting/verdicts.ts";
import { type Feedback, feedbackSchema } from "../../src/schemas/feedback.ts";
import { type Verdicts, verdictsSchema } from "../../src/schemas/verdicts.ts";
import { sha256Hex } from "../../src/utils/hash.ts";
import {
  evalInput,
  type RenderInput,
  reviewDataFor,
  triggerInput,
} from "../support/render-input.ts";

interface DomEvent {
  readonly defaultPrevented: boolean;
}

interface DomElement {
  value: string;
  checked: boolean;
  disabled: boolean;
  readonly textContent: string | null;
  click(): void;
  dispatchEvent(event: DomEvent): boolean;
}

interface DomWindow {
  TextDecoder: typeof TextDecoder;
  readonly document: {
    querySelector(selectors: string): DomElement | null;
    querySelectorAll(selectors: string): ArrayLike<DomElement>;
  };
  readonly URL: {
    createObjectURL?: (blob: { text(): Promise<string> }) => string;
    revokeObjectURL?: (url: string) => void;
  };
  readonly Event: new (
    type: string,
    init?: { bubbles?: boolean; cancelable?: boolean },
  ) => DomEvent;
  readonly File: new (parts: string[], name: string, options: { type: string }) => object;
  eval(code: string): unknown;
  dispatchEvent(event: DomEvent): boolean;
  close(): void;
}

interface Page {
  window: DomWindow;
  /** The text of each file the page downloaded. */
  downloads: string[];
  status: () => string;
  decision: (id: string) => DomElement;
  comment: (id: string) => DomElement;
  exportFeedback: () => Promise<Feedback>;
  load: (name: string, text: string) => Promise<void>;
  element: (selector: string) => DomElement;
  exportVerdicts: () => Promise<Verdicts>;
  loadVerdicts: (text: string | Uint8Array, size?: number) => Promise<void>;
}

const open: DomWindow[] = [];
/** What the pages reported as errors, such as an exception in the script. */
const errors: string[] = [];

afterEach(() => {
  for (const window of open.splice(0)) window.close();
  expect(errors.splice(0)).toEqual([]);
});

/**
 * Renders the page, parses it as a browser would and runs its script in the page, with downloads
 * captured instead of saved: jsdom has no URL.createObjectURL.
 */
function openPage(input: RenderInput, review?: ReviewData): Page {
  const markup = renderHtml({
    summary: input.summary,
    suite: input.suite,
    trials: input.trials,
    notes: input.notes,
    transcripts: input.transcripts,
    ...(review === undefined ? {} : { review }),
  });
  const virtualConsole = new VirtualConsole().on("jsdomError", (error) => {
    errors.push(error.message);
  });
  const dom = new JSDOM(markup, {
    url: "file:///C:/runs/demo/review.html",
    runScripts: "outside-only",
    virtualConsole,
  });
  const window = dom.window as DomWindow;
  window.TextDecoder = TextDecoder;
  open.push(window);
  const blobs: { text(): Promise<string> }[] = [];
  window.URL.createObjectURL = (blob) => {
    blobs.push(blob);
    return `blob:null/${blobs.length}`;
  };
  window.URL.revokeObjectURL = () => undefined;
  window.eval(`document.addEventListener("click", (event) => {
    if (event.target.closest("a[download]")) event.preventDefault();
  });`);
  window.eval(REVIEW_SCRIPT);
  const element = (selector: string): DomElement => {
    const found = window.document.querySelector(selector);
    if (!found) throw new Error(`The page has no ${selector}`);
    return found;
  };
  const status = () => element("#review-status").textContent ?? "";
  const page: Page = {
    window,
    downloads: [],
    element,
    status,
    decision: (id) => element(`#${id}-decision`),
    comment: (id) => element(`#${id}-comment`),
    exportFeedback: async () => {
      const before = blobs.length;
      element("#review-export").click();
      const blob = blobs[before];
      if (!blob) throw new Error("Nothing was downloaded");
      const text = await blob.text();
      page.downloads.push(text);
      return JSON.parse(text) as Feedback;
    },
    load: async (name, text) => {
      const loader = element("#review-load");
      const file = new window.File([text], name, { type: "application/json" });
      Object.defineProperty(loader, "files", { configurable: true, value: [file] });
      const before = status();
      loader.dispatchEvent(new window.Event("change", { bubbles: true }));
      await vi.waitFor(() => {
        if (status() === before) throw new Error(`The page did not respond to ${name}`);
      });
    },
    exportVerdicts: async () => {
      const before = blobs.length;
      element("#verdicts-export").click();
      const blob = blobs[before];
      if (!blob) throw new Error(element("#verdicts-status").textContent ?? "No download");
      return JSON.parse(await blob.text()) as Verdicts;
    },
    loadVerdicts: async (text, size) => {
      const bytes = typeof text === "string" ? new TextEncoder().encode(text) : text;
      const loader = element("#verdicts-load");
      Object.defineProperty(loader, "files", {
        configurable: true,
        value: [{ size: size ?? bytes.byteLength, arrayBuffer: async () => bytes }],
      });
      loader.dispatchEvent(new window.Event("change", { bubbles: true }));
      await vi.waitFor(() => {
        expect(element("#verdicts-status").textContent).toMatch(/Loaded|Could not load/);
      });
    },
  };
  return page;
}

function choose(page: Page, id: string, decision: string, comment?: string): void {
  const select = page.decision(id);
  select.value = decision;
  select.dispatchEvent(new page.window.Event("change", { bubbles: true }));
  if (comment !== undefined) {
    const box = page.comment(id);
    box.value = comment;
    box.dispatchEvent(new page.window.Event("input", { bubbles: true }));
  }
}

describe("the review page script", () => {
  it("starts with no case reviewed, and counts decisions as they are made", () => {
    const page = openPage(triggerInput());
    expect(page.status()).toBe("0 of 2 cases reviewed.");
    choose(page, "review-case-1", "good");
    expect(page.status()).toBe("1 of 2 cases reviewed. Not downloaded yet.");
    choose(page, "review-overall", "needs-work");
    expect(page.status()).toBe("1 of 2 cases reviewed. Not downloaded yet.");
  });

  function outputReview(input: RenderInput): ReviewData {
    const { review } = reviewDataFor(input);
    review.outputs = input.trials.map(({ run }) => ({
      evalId: run.evalId,
      arm: run.arm,
      trial: run.trial,
      task: "Recorded task",
      answer: "Recorded answer",
      answerSha256: sha256Hex("Recorded answer"),
    }));
    return review;
  }

  describe("per-output verdict controls", () => {
    it("renders escaped output controls independently of taste grading guards", () => {
      const input = evalInput();
      const trial = input.trials[0];
      if (trial?.grading.kind !== "execution") throw new Error("Missing execution trial");
      trial.grading.assertions.push({
        id: "taste",
        type: "taste",
        passed: false,
        message: "Waiting for a human verdict",
      });
      const output = {
        evalId: trial.run.evalId,
        arm: trial.run.arm,
        trial: trial.run.trial,
        task: "A synthetic taste task",
        answer: '<script>alert("answer")</script>',
        answerSha256: sha256Hex('<script>alert("answer")</script>'),
      };
      const markup = verdictControls(
        output,
        {
          ...output,
          verdict: "rejected",
          note: "</textarea><script>no</script>",
          saveAsExample: true,
        },
        "taste-output",
      ).value;
      expect(markup).toContain('value="rejected" selected');
      expect(markup).toContain('type="checkbox" checked');
      expect(markup).toContain("&lt;script&gt;");
      expect(markup).not.toContain("<script>");
      expect(markup).toContain(output.answerSha256);
      expect(trial.grading.assertions.at(-1)?.type).toBe("taste");
    });

    it.each([triggerInput, evalInput])(
      "keeps all outputs pending, independently of feedback",
      async (make) => {
        const input = make();
        const page = openPage(input, outputReview(input));
        const record = await page.exportVerdicts();
        expect(verdictsSchema.safeParse(record).success).toBe(true);
        expect(record.outputs).toHaveLength(input.trials.length);
        expect(record.outputs.every((entry) => entry.verdict === "pending")).toBe(true);
        expect(record.outputs.every((entry) => !Object.hasOwn(entry, "saveAsExample"))).toBe(true);
        expect(page.window.document.querySelectorAll("[data-output-review]")).toHaveLength(
          input.trials.length,
        );
      },
    );

    it("enables save-as-example only after deciding and preserves notes as text", async () => {
      const input = evalInput();
      const page = openPage(input, outputReview(input));
      const select = page.element("[data-output-review] select");
      const save = page.element('[data-output-review] input[type="checkbox"]');
      const note = page.element("[data-output-review] textarea");
      expect(save.disabled).toBe(true);
      const oldStatus = page.status();
      select.value = "approved";
      select.dispatchEvent(new page.window.Event("change", { bubbles: true }));
      expect(save.disabled).toBe(false);
      save.checked = true;
      note.value = '</textarea><script>alert("no")</script>';
      const record = await page.exportVerdicts();
      expect(record.outputs[0]).toMatchObject({
        verdict: "approved",
        saveAsExample: true,
        note: note.value,
      });
      expect(page.status()).toBe(oldStatus);
      select.value = "pending";
      select.dispatchEvent(new page.window.Event("change", { bubbles: true }));
      expect(save.checked).toBe(false);
      expect(save.disabled).toBe(true);
      expect((await page.exportVerdicts()).outputs[0]).not.toHaveProperty("saveAsExample");
      const feedback = await page.exportFeedback();
      expect(feedbackSchema.safeParse(feedback).success).toBe(true);
      expect(feedback).not.toHaveProperty("outputs");
    });

    it.each(["feedback", "verdicts"] as const)(
      "keeps beforeunload dirty after downloading only %s, until both downloads finish",
      async (first) => {
        const input = evalInput();
        const page = openPage(input, outputReview(input));
        const leave = () => {
          const event = new page.window.Event("beforeunload", { cancelable: true });
          page.window.dispatchEvent(event);
          return event.defaultPrevented;
        };
        expect(leave()).toBe(false);
        choose(page, "review-case-1", "needs-work", "Separate case feedback.");
        const select = page.element("[data-output-review] select");
        select.value = "approved";
        select.dispatchEvent(new page.window.Event("change", { bubbles: true }));
        expect(leave()).toBe(true);
        if (first === "feedback") {
          await page.exportFeedback();
          expect(leave()).toBe(true);
          await page.exportVerdicts();
        } else {
          await page.exportVerdicts();
          expect(leave()).toBe(true);
          await page.exportFeedback();
        }
        expect(leave()).toBe(false);
      },
    );

    it("imports saved decisions and resets missing outputs to pending", async () => {
      const input = evalInput();
      const review = outputReview(input);
      review.verdicts = pendingVerdicts(
        input.summary.skill,
        input.summary.benchmarkId,
        review.outputs ?? [],
      );
      for (const entry of review.verdicts.outputs) entry.verdict = "rejected";
      const page = openPage(input, review);
      const record = await page.exportVerdicts();
      record.outputs = record.outputs.slice(0, 1);
      const first = record.outputs[0];
      if (!first) throw new Error("Missing first verdict");
      first.verdict = "approved";
      first.saveAsExample = true;
      first.note = "\n<script>not markup</script>";
      await page.loadVerdicts(JSON.stringify(record));
      const imported = await page.exportVerdicts();
      expect(imported.outputs[0]).toEqual(first);
      expect(imported.outputs.slice(1).every((entry) => entry.verdict === "pending")).toBe(true);
      expect(page.element("[data-output-review] textarea").value).toBe(first.note);
      expect(page.window.document.querySelectorAll("script")).toHaveLength(1);
    });

    it.each([
      [
        "run",
        (r: Verdicts) => {
          r.benchmarkId = "other";
        },
      ],
      [
        "snapshot",
        (r: Verdicts) => {
          r.skill.snapshotSha256 = "f".repeat(64);
        },
      ],
      [
        "skill",
        (r: Verdicts) => {
          r.skill.name = "other";
        },
      ],
      [
        "unknown output",
        (r: Verdicts) => {
          if (r.outputs[0]) r.outputs[0].evalId = "unknown";
        },
      ],
      [
        "digest",
        (r: Verdicts) => {
          if (r.outputs[0]) r.outputs[0].answerSha256 = "e".repeat(64);
        },
      ],
      [
        "duplicate",
        (r: Verdicts) => {
          if (r.outputs[0]) r.outputs.push(r.outputs[0]);
        },
      ],
      [
        "note",
        (r: Verdicts) => {
          if (r.outputs[0]) r.outputs[0].note = "x".repeat(1001);
        },
      ],
      [
        "pending save",
        (r: Verdicts) => {
          if (r.outputs[0]) r.outputs[0].saveAsExample = false;
        },
      ],
      [
        "unknown field",
        (r: Verdicts) => {
          Object.assign(r, { typo: true });
        },
      ],
      [
        "timestamp",
        (r: Verdicts) => {
          r.savedAt = "2026-02-31T00:00:00Z";
        },
      ],
    ])("rejects tampered %s without changing controls", async (_label, mutate) => {
      const input = evalInput();
      const page = openPage(input, outputReview(input));
      const before = await page.exportVerdicts();
      const bad = structuredClone(before);
      mutate(bad);
      await page.loadVerdicts(JSON.stringify(bad));
      expect(page.element("#verdicts-status").textContent).toContain("Could not load");
      expect((await page.exportVerdicts()).outputs).toEqual(before.outputs);
    });

    it("rejects oversized bytes before reading and malformed UTF-8 before parsing", async () => {
      const input = evalInput();
      const page = openPage(input, outputReview(input));
      await page.loadVerdicts("{}", 5 * 1024 * 1024 + 1);
      expect(page.element("#verdicts-status").textContent).toContain("byte limit");
      page.element("#verdicts-export").click();
      await page.loadVerdicts(new Uint8Array([0xff]));
      expect(page.element("#verdicts-status").textContent).toContain("Could not load");
    });
  });

  it("downloads feedback.json that the schema accepts, unreviewed cases included as such", async () => {
    const input = triggerInput();
    const page = openPage(input);
    choose(page, "review-case-1", "needs-work", "Ask about reorder levels too.\nAnd SKUs.");
    choose(page, "review-overall", "needs-work", "Close.");
    const feedback = await page.exportFeedback();

    expect(feedbackSchema.safeParse(feedback).success).toBe(true);
    expect(feedback).toMatchObject({
      schemaVersion: 1,
      benchmarkId: input.summary.benchmarkId,
      skill: { name: "demo-skill", snapshotSha256: input.summary.skill.snapshotSha256 },
      status: "in-progress",
      overall: { decision: "needs-work", comment: "Close." },
      reviews: [
        {
          caseId: "asks-for-report",
          decision: "needs-work",
          comment: "Ask about reorder levels too.\nAnd SKUs.",
        },
        { caseId: "unrelated", decision: "unreviewed", comment: "" },
      ],
    });
    expect(Number.isNaN(Date.parse(feedback.exportedAt))).toBe(false);
    expect(page.downloads[0]?.endsWith("\n")).toBe(true);
    expect(page.status()).toContain("1 of 2 cases reviewed. Downloaded feedback.json");
  });

  it("marks the review complete only once every case has a decision", async () => {
    const page = openPage(triggerInput());
    choose(page, "review-case-1", "good");
    choose(page, "review-case-2", "good");
    const feedback = await page.exportFeedback();
    expect(feedback.status).toBe("complete");
    expect(feedbackSchema.safeParse(feedback).success).toBe(true);
  });

  it("starts from the feedback.json the report was built with, and exports it unchanged", async () => {
    const input = evalInput();
    const { review } = reviewDataFor(input);
    expect(feedbackSchema.safeParse(review.feedback).success).toBe(true);
    const page = openPage(input, review);
    expect(page.decision("review-case-1").value).toBe("good");
    expect(page.comment("review-case-1").value).toBe("Keep this.");
    expect(page.decision("review-overall").value).toBe("needs-work");
    expect(page.status()).toBe("1 of 1 cases reviewed.");
    const feedback = await page.exportFeedback();
    expect(feedback.reviews).toEqual(review.feedback?.reviews);
    expect(feedback.overall).toEqual(review.feedback?.overall);
    expect(feedback.status).toBe("complete");
  });

  it("loads a feedback.json for this benchmark, resetting cases it does not mention", async () => {
    const input = triggerInput();
    const page = openPage(input);
    choose(page, "review-case-2", "good", "Was fine.");
    const saved = {
      schemaVersion: 1,
      benchmarkId: input.summary.benchmarkId,
      reviews: [{ caseId: "asks-for-report", decision: "needs-work", comment: "Missed it." }],
      overall: { decision: "good", comment: "" },
    };
    await page.load("feedback.json", JSON.stringify(saved));
    expect(page.status()).toBe("Loaded 1 case review from feedback.json. 1 of 2 cases reviewed.");
    expect(page.decision("review-case-1").value).toBe("needs-work");
    expect(page.comment("review-case-1").value).toBe("Missed it.");
    expect(page.decision("review-case-2").value).toBe("unreviewed");
    expect(page.comment("review-case-2").value).toBe("");
    expect(page.decision("review-overall").value).toBe("good");
  });

  it("refuses a file for another benchmark or in another format, and changes nothing", async () => {
    const page = openPage(triggerInput());
    choose(page, "review-case-1", "good", "Mine.");
    await page.load(
      "other.json",
      JSON.stringify({ schemaVersion: 1, benchmarkId: "elsewhere", reviews: [] }),
    );
    expect(page.status()).toBe(
      "Could not load other.json: it is the review of another benchmark, elsewhere",
    );
    await page.load("notes.json", JSON.stringify({ reviews: [] }));
    expect(page.status()).toBe("Could not load notes.json: it is not a skillforge feedback.json");
    await page.load("broken.json", "{");
    expect(page.status()).toMatch(/^Could not load broken\.json: /);
    expect(page.decision("review-case-1").value).toBe("good");
    expect(page.comment("review-case-1").value).toBe("Mine.");
  });

  it("ignores unknown decisions in a loaded file and shows text only as text", async () => {
    const input = triggerInput();
    const page = openPage(input);
    const markup = '<img src=x onerror="alert(1)">';
    await page.load(
      "feedback.json",
      JSON.stringify({
        schemaVersion: 1,
        benchmarkId: input.summary.benchmarkId,
        reviews: [{ caseId: "asks-for-report", decision: "approve-everything", comment: markup }],
        overall: { decision: "good", comment: markup },
      }),
    );
    expect(page.decision("review-case-1").value).toBe("unreviewed");
    expect(page.comment("review-case-1").value).toBe(markup);
    expect(page.window.document.querySelectorAll("img")).toHaveLength(0);
  });

  it("warns before leaving with a review that was not downloaded", async () => {
    const page = openPage(triggerInput());
    const leave = () => {
      const event = new page.window.Event("beforeunload", { cancelable: true });
      page.window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leave()).toBe(false);
    choose(page, "review-case-1", "good");
    expect(leave()).toBe(true);
    await page.exportFeedback();
    expect(leave()).toBe(false);
  });
});
