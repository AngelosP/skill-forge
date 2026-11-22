import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHtml } from "../../src/reporting/html.ts";
import type { ReviewData } from "../../src/reporting/review-data.ts";
import { REVIEW_SCRIPT } from "../../src/reporting/review-script.ts";
import { type Feedback, feedbackSchema } from "../../src/schemas/feedback.ts";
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
  readonly textContent: string | null;
  click(): void;
  dispatchEvent(event: DomEvent): boolean;
}

interface DomWindow {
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
  open.push(window);
  const blobs: { text(): Promise<string> }[] = [];
  window.URL.createObjectURL = (blob) => {
    blobs.push(blob);
    return `blob:null/${blobs.length}`;
  };
  window.URL.revokeObjectURL = () => undefined;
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
