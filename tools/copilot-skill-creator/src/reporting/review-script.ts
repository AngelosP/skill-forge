import { createHash } from "node:crypto";
import { FEEDBACK_DECISIONS, FEEDBACK_FILE, FEEDBACK_SCHEMA_VERSION } from "../schemas/feedback.ts";

/**
 * The review page's only script. It reads the review controls and downloads what they hold as
 * feedback.json (or fills them from one), and never touches the network: the page's policy allows
 * this exact text, by hash, and nothing else. It sets text with `value` and `textContent` only.
 */
export const REVIEW_SCRIPT = `
(() => {
  "use strict";
  const DECISIONS = ${JSON.stringify(FEEDBACK_DECISIONS)};
  const root = document.getElementById("review");
  const status = document.getElementById("review-status");
  const exportButton = document.getElementById("review-export");
  const loader = document.getElementById("review-load");
  const overall = document.querySelector('fieldset[data-review="overall"]');
  if (!root || !status || !exportButton || !loader || !overall) return;
  let dirty = false;
  const cases = () => Array.from(document.querySelectorAll("fieldset[data-case-id]"));
  const read = (box) => ({
    decision: box.querySelector("select").value,
    comment: box.querySelector("textarea").value,
  });
  const write = (box, entry) => {
    const decision = entry && DECISIONS.includes(entry.decision) ? entry.decision : "unreviewed";
    const comment = entry && typeof entry.comment === "string" ? entry.comment : "";
    box.querySelector("select").value = decision;
    box.querySelector("textarea").value = comment;
  };
  const progress = () => {
    const all = cases();
    const done = all.filter((box) => read(box).decision !== "unreviewed").length;
    return done + " of " + all.length + " cases reviewed." + (dirty ? " Not downloaded yet." : "");
  };
  const say = (text) => {
    status.textContent = text;
  };
  const collect = () => {
    const reviews = cases().map((box) => ({ caseId: box.dataset.caseId, ...read(box) }));
    return {
      schemaVersion: ${FEEDBACK_SCHEMA_VERSION},
      benchmarkId: root.dataset.benchmarkId,
      skill: { name: root.dataset.skill, snapshotSha256: root.dataset.snapshotSha256 },
      exportedAt: new Date().toISOString(),
      status: reviews.every((r) => r.decision !== "unreviewed") ? "complete" : "in-progress",
      overall: read(overall),
      reviews,
    };
  };
  const changed = (event) => {
    const target = event.target;
    if (target && target.closest && target.closest("fieldset.review")) {
      dirty = true;
      say(progress());
    }
  };
  document.addEventListener("input", changed);
  document.addEventListener("change", changed);
  exportButton.addEventListener("click", () => {
    const text = JSON.stringify(collect(), null, 2) + "\\n";
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = ${JSON.stringify(FEEDBACK_FILE)};
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    dirty = false;
    say(progress() + " Downloaded ${FEEDBACK_FILE}: move it into this benchmark folder, next to review.html.");
  });
  loader.addEventListener("change", async () => {
    const file = loader.files && loader.files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!data || data.schemaVersion !== ${FEEDBACK_SCHEMA_VERSION} || !Array.isArray(data.reviews)) {
        throw new Error("it is not a skillforge ${FEEDBACK_FILE}");
      }
      if (data.benchmarkId !== root.dataset.benchmarkId) {
        throw new Error("it is the review of another benchmark, " + String(data.benchmarkId));
      }
      const byCase = new Map();
      for (const entry of data.reviews) {
        if (entry && typeof entry.caseId === "string") byCase.set(entry.caseId, entry);
      }
      let found = 0;
      for (const box of cases()) {
        const entry = byCase.get(box.dataset.caseId);
        if (entry) found += 1;
        write(box, entry);
      }
      write(overall, data.overall);
      dirty = false;
      say("Loaded " + found + (found === 1 ? " case review" : " case reviews") + " from " + file.name + ". " + progress());
    } catch (error) {
      say("Could not load " + file.name + ": " + (error && error.message ? error.message : String(error)));
    } finally {
      loader.value = "";
    }
  });
  window.addEventListener("beforeunload", (event) => {
    if (!dirty) return;
    event.preventDefault();
    event.returnValue = "";
  });
  say(progress());
})();
`;

/** The CSP source that allows exactly `REVIEW_SCRIPT` to run. */
export const REVIEW_SCRIPT_SOURCE = `'sha256-${createHash("sha256").update(REVIEW_SCRIPT, "utf8").digest("base64")}'`;
