import { createHash } from "node:crypto";
import { FEEDBACK_DECISIONS, FEEDBACK_FILE, FEEDBACK_SCHEMA_VERSION } from "../schemas/feedback.ts";
import {
  MAX_VERDICT_NOTE_CHARS,
  MAX_VERDICT_OUTPUTS,
  MAX_VERDICTS_BYTES,
} from "../schemas/verdicts.ts";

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
  let verdictsDirty = false;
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
    if (target && target.closest && target.closest("fieldset.review") && !target.closest("[data-output-review]")) {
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
    if (!dirty && !verdictsDirty) return;
    event.preventDefault();
    event.returnValue = "";
  });
  say(progress());

  const verdictStatus = document.getElementById("verdicts-status");
  const verdictExport = document.getElementById("verdicts-export");
  const verdictLoader = document.getElementById("verdicts-load");
  if (!verdictStatus || !verdictExport || !verdictLoader) return;
  const outputs = Array.from(document.querySelectorAll("fieldset[data-output-review]"));
  const identity = (box) => ({
    evalId: box.dataset.evalId,
    arm: box.dataset.arm,
    trial: Number(box.dataset.trial),
    answerSha256: box.dataset.answerSha256 || null,
  });
  const key = (entry) => JSON.stringify([entry.evalId, entry.arm, entry.trial]);
  const expected = new Map(outputs.map((box) => [key(identity(box)), identity(box)]));
  const verdictProgress = () => {
    const pending = outputs.filter((box) => box.querySelector("select").value === "pending").length;
    return (outputs.length - pending) + " of " + outputs.length + " outputs decided; " +
      pending + " pending." + (verdictsDirty ? " Not downloaded yet." : "");
  };
  const sayVerdicts = (text) => { verdictStatus.textContent = text; };
  const syncSave = (box) => {
    const checkbox = box.querySelector('input[type="checkbox"]');
    checkbox.disabled = box.querySelector("select").value === "pending";
    if (checkbox.disabled) checkbox.checked = false;
  };
  const writeVerdict = (box, entry) => {
    box.querySelector("select").value = entry ? entry.verdict : "pending";
    box.querySelector("textarea").value = entry && entry.note !== undefined ? entry.note : "";
    box.querySelector('input[type="checkbox"]').checked = !!(entry && entry.saveAsExample);
    syncSave(box);
  };
  const collectVerdicts = () => ({
    schemaVersion: 1,
    benchmarkId: root.dataset.benchmarkId,
    skill: { name: root.dataset.skill, snapshotSha256: root.dataset.snapshotSha256 },
    savedAt: new Date().toISOString(),
    outputs: outputs.map((box) => {
      const verdict = box.querySelector("select").value;
      const note = box.querySelector("textarea").value;
      return {
        ...identity(box),
        verdict,
        ...(note === "" ? {} : { note }),
        ...(verdict === "pending" ? {} : { saveAsExample: box.querySelector('input[type="checkbox"]').checked }),
      };
    }),
  });
  const object = (value, allowed, required, label) => {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        Object.keys(value).some((field) => !allowed.includes(field)) ||
        required.some((field) => !Object.prototype.hasOwnProperty.call(value, field))) {
      throw new Error(label + " has missing or unknown fields");
    }
  };
  const validateVerdicts = (data) => {
    const fields = ["schemaVersion", "benchmarkId", "skill", "savedAt", "outputs"];
    object(data, fields, fields, "verdicts.json");
    object(data.skill, ["name", "snapshotSha256"], ["name", "snapshotSha256"], "skill");
    if (data.schemaVersion !== 1) throw new Error("unsupported verdicts schemaVersion");
    if (data.benchmarkId !== root.dataset.benchmarkId) throw new Error("different benchmark");
    if (data.skill.name !== root.dataset.skill) throw new Error("different skill name");
    if (data.skill.snapshotSha256 !== root.dataset.snapshotSha256) throw new Error("different skill snapshot");
    if (typeof data.savedAt !== "string" ||
        !/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?(?:Z|[+-]\\d{2}:\\d{2})$/.test(data.savedAt) ||
        !Number.isFinite(Date.parse(data.savedAt))) throw new Error("invalid savedAt timestamp");
    const datePart = data.savedAt.slice(0, 10);
    if (new Date(datePart + "T00:00:00Z").toISOString().slice(0, 10) !== datePart ||
        Number(data.savedAt.slice(11, 13)) > 23) throw new Error("invalid savedAt timestamp");
    if (!Array.isArray(data.outputs) || data.outputs.length > ${MAX_VERDICT_OUTPUTS}) {
      throw new Error("invalid outputs list");
    }
    const byKey = new Map();
    for (const entry of data.outputs) {
      object(entry, ["evalId", "arm", "trial", "answerSha256", "verdict", "note", "saveAsExample"],
        ["evalId", "arm", "trial", "answerSha256", "verdict"], "output");
      const id = key(entry);
      const recorded = expected.get(id);
      if (!recorded) throw new Error("unknown output " + id);
      if (byKey.has(id)) throw new Error("duplicate output " + id);
      if (entry.answerSha256 !== recorded.answerSha256) throw new Error("final answer digest does not match for " + id);
      if (!["pending", "approved", "rejected"].includes(entry.verdict)) throw new Error("invalid output verdict");
      if (Object.prototype.hasOwnProperty.call(entry, "note") &&
          (typeof entry.note !== "string" || entry.note.length > ${MAX_VERDICT_NOTE_CHARS})) {
        throw new Error("output note exceeds ${MAX_VERDICT_NOTE_CHARS} characters or is not text");
      }
      if (Object.prototype.hasOwnProperty.call(entry, "saveAsExample") &&
          (typeof entry.saveAsExample !== "boolean" || entry.verdict === "pending")) {
        throw new Error("saveAsExample is allowed only on decided outputs");
      }
      byKey.set(id, entry);
    }
    return byKey;
  };
  const verdictChanged = (event) => {
    const target = event.target;
    const box = target && target.closest && target.closest("[data-output-review]");
    if (!box) return;
    syncSave(box);
    verdictsDirty = true;
    sayVerdicts(verdictProgress());
  };
  document.addEventListener("input", verdictChanged);
  document.addEventListener("change", verdictChanged);
  verdictExport.addEventListener("click", () => {
    try {
      const data = collectVerdicts();
      validateVerdicts(data);
      const blob = new Blob([JSON.stringify(data, null, 2) + "\\n"], { type: "application/json" });
      if (blob.size > ${MAX_VERDICTS_BYTES}) throw new Error("verdicts.json exceeds the ${MAX_VERDICTS_BYTES} byte limit");
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "verdicts.json";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      verdictsDirty = false;
      sayVerdicts(verdictProgress() + " Downloaded verdicts.json. Use review load to save it beside the run.");
    } catch (error) {
      sayVerdicts("Could not download verdicts.json: " + error.message);
    }
  });
  verdictLoader.addEventListener("change", async () => {
    const file = verdictLoader.files && verdictLoader.files[0];
    if (!file) return;
    try {
      if (file.size > ${MAX_VERDICTS_BYTES}) throw new Error("file exceeds the ${MAX_VERDICTS_BYTES} byte limit");
      const bytes = await file.arrayBuffer();
      if (bytes.byteLength > ${MAX_VERDICTS_BYTES}) throw new Error("file exceeds the byte limit");
      const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      const byKey = validateVerdicts(data);
      for (const box of outputs) writeVerdict(box, byKey.get(key(identity(box))));
      verdictsDirty = false;
      sayVerdicts("Loaded verdicts.json. " + verdictProgress());
    } catch (error) {
      sayVerdicts("Could not load verdicts.json: " + (error && error.message ? error.message : String(error)));
    } finally {
      verdictLoader.value = "";
    }
  });
  outputs.forEach(syncSave);
  sayVerdicts(verdictProgress());
})();
`;

/** The CSP source that allows exactly `REVIEW_SCRIPT` to run. */
export const REVIEW_SCRIPT_SOURCE = `'sha256-${createHash("sha256").update(REVIEW_SCRIPT, "utf8").digest("base64")}'`;
