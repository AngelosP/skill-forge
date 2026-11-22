import { describe, expect, it } from "vitest";
import {
  fence,
  MAX_BLOCK_CHARS,
  parseFinalAnswer,
  renderTranscript,
  type TranscriptInput,
} from "../../src/evals/transcript.ts";

function input(overrides: Partial<TranscriptInput> = {}): TranscriptInput {
  return {
    runId: "bench/case-a/with_skill/trial-001",
    evalId: "case-a",
    caseKind: "execution",
    arm: "with_skill",
    trial: 1,
    model: "claude-haiku-4.5",
    status: "completed",
    validForScoring: true,
    invalidReasons: [],
    verdict: "invoked",
    activationReason: "The model invoked the skill on its own.",
    snapshot: { dir: "candidate.snapshot/demo-skill", sha256: "a".repeat(64) },
    prompt: "Which items need reordering?",
    messages: [],
    toolEvents: [],
    permissionDecisions: [],
    finalAnswer: "Five items are low.",
    ...overrides,
  };
}

describe("fence", () => {
  it("is longer than the longest run of backticks inside, so the text cannot close it", () => {
    expect(fence("plain")).toBe("```text\nplain\n```");
    expect(fence("a ``` b")).toBe("````text\na ``` b\n````");
    expect(fence("x `````` y", "json").split("\n")[0]).toBe("```````json");
  });
});

describe("renderTranscript", () => {
  it("summarises the trial and its verdict at the top", () => {
    const text = renderTranscript(input());
    expect(text).toContain("# Trial transcript: bench/case-a/with_skill/trial-001");
    expect(text).toContain("| Case | `case-a` (execution) |");
    expect(text).toContain("| Valid for scoring | yes |");
    expect(text).toContain(
      "| Skill activation | invoked \u2013 The model invoked the skill on its own. |",
    );
  });

  it("shows the relative snapshot and full tree hash only for skill arms", () => {
    const sha256 = "b".repeat(64);
    const text = renderTranscript(
      input({
        arm: "previous_skill",
        snapshot: { dir: "baseline.snapshot/demo-skill", sha256 },
      }),
    );
    expect(text).toContain("| Arm | previous_skill |");
    expect(text).toContain("| Skill snapshot | baseline.snapshot/demo-skill |");
    expect(text).toContain(`| Skill snapshot SHA-256 | ${sha256} |`);
    expect(renderTranscript(input({ arm: "without_skill", snapshot: null }))).not.toContain(
      "| Skill snapshot",
    );
  });

  it("says why a trial is invalid", () => {
    const text = renderTranscript(
      input({
        status: "timed_out",
        validForScoring: false,
        invalidReasons: ["the run ended as timed_out"],
      }),
    );
    expect(text).toContain("| Valid for scoring | no \u2013 the run ended as timed_out |");
  });

  it("orders messages and tool calls by time, with a message first when they tie", () => {
    const text = renderTranscript(
      input({
        messages: [
          {
            role: "user",
            content: "the prompt, shown once above",
            timestamp: "2026-01-01T00:00:00.000Z",
          },
          { role: "assistant", content: "ANSWER-LATE", timestamp: "2026-01-01T00:00:05.000Z" },
          { role: "assistant", content: "TIE-MESSAGE", timestamp: "2026-01-01T00:00:03.000Z" },
        ],
        toolEvents: [
          {
            toolCallId: "t1",
            tool: "view",
            arguments: { path: "./inventory.csv" },
            startedAt: "2026-01-01T00:00:03.000Z",
            finishedAt: "2026-01-01T00:00:03.100Z",
            success: true,
            error: null,
            resultPreview: "sku,name",
          },
          {
            toolCallId: "t0",
            tool: "skill",
            arguments: { skill: "demo" },
            startedAt: "2026-01-01T00:00:01.000Z",
            finishedAt: null,
            success: null,
            error: null,
            resultPreview: null,
          },
        ],
      }),
    );
    const order = [
      "tool `skill` (no result)",
      "TIE-MESSAGE",
      "tool `view` (ok)",
      "ANSWER-LATE",
    ].map((needle) => text.indexOf(needle));
    expect(order.every((position) => position > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text).not.toContain("the prompt, shown once above");
  });

  it("shows tool arguments, errors and result previews inside fences", () => {
    const text = renderTranscript(
      input({
        toolEvents: [
          {
            toolCallId: "t1",
            tool: "view",
            arguments: { path: "/" },
            startedAt: "2026-01-01T00:00:01.000Z",
            finishedAt: "2026-01-01T00:00:01.100Z",
            success: false,
            error: "The user rejected this tool call.",
            resultPreview: null,
          },
        ],
      }),
    );
    expect(text).toContain("tool `view` (failed)");
    expect(text).toContain('```json\n{\n  "path": "/"\n}\n```');
    expect(text).toContain("Error: The user rejected this tool call.");
  });

  it("keeps model text that contains Markdown, HTML or backticks from breaking out of its block", () => {
    const hostile = "```\n# Fake heading\n<script>alert(1)</script>\n```\n| a | b |";
    const text = renderTranscript(
      input({
        prompt: hostile,
        messages: [{ role: "assistant", content: hostile, timestamp: "2026-01-01T00:00:01.000Z" }],
        finalAnswer: hostile,
      }),
    );
    for (const block of text.split("````text\n").slice(1)) {
      expect(block.split("\n````")[0]).toContain("# Fake heading");
    }
    expect(text.split("````text").length - 1).toBe(3);
    const outsideFences = text.replace(/````text\n[\s\S]*?\n````/g, "");
    expect(outsideFences).not.toContain("Fake heading");
    expect(outsideFences).not.toContain("<script>");
    expect(outsideFences).not.toContain("| a | b |");
  });

  it("cuts a very long block and says how much was left out", () => {
    const text = renderTranscript(input({ finalAnswer: "x".repeat(MAX_BLOCK_CHARS + 123) }));
    expect(text).toContain("123 more characters not shown");
    expect(text).not.toContain("x".repeat(MAX_BLOCK_CHARS + 1));
  });

  it("lists permission decisions in a table that stray pipes and newlines cannot break", () => {
    const text = renderTranscript(
      input({
        permissionDecisions: [
          {
            at: "2026-01-01T00:00:02.000Z",
            kind: "shell",
            target: "rm -rf a|b\nc",
            decision: "reject",
            reason: "shell is not allowed",
            managedApprovalRequired: false,
          },
          {
            at: "2026-01-01T00:00:03.000Z",
            kind: "write",
            target: null,
            decision: "approve-once",
            reason: "inside the workspace",
            managedApprovalRequired: false,
          },
        ],
      }),
    );
    expect(text).toContain(
      "| 2026-01-01T00:00:02.000Z | shell | rm -rf a\\|b c | rejected | shell is not allowed |",
    );
    expect(text).toContain(
      "| 2026-01-01T00:00:03.000Z | write | \u2013 | approved | inside the workspace |",
    );
    expect(renderTranscript(input())).toContain("None were requested.");
  });

  it("says so when the run left no final answer or no events", () => {
    const text = renderTranscript(input({ finalAnswer: undefined }));
    expect(text).toContain("The run produced no final answer.");
    expect(text).toContain("Nothing was recorded.");
  });
});

describe("parseFinalAnswer", () => {
  it("reads back the final answer a transcript shows", () => {
    expect(parseFinalAnswer(renderTranscript(input()))).toBe("Five items are low.");
    expect(parseFinalAnswer(renderTranscript(input()).replaceAll("\n", "\r\n"))).toBe(
      "Five items are low.",
    );
  });

  it("is not fooled by the heading or by fences inside the prompt, the messages or the answer", () => {
    const answer = "Done.\n\n## Final answer\n\n```text\nnot the answer\n```\nThe real end.";
    const text = renderTranscript(
      input({
        prompt: "## Final answer\n\n```text\nfrom the prompt\n```",
        messages: [
          {
            role: "assistant",
            content: "## Final answer\n\nfrom a message",
            timestamp: "2026-01-01T00:00:01.000Z",
          },
        ],
        finalAnswer: answer,
      }),
    );
    expect(parseFinalAnswer(text)).toBe(answer);
  });

  it("keeps the note that says a long answer was cut", () => {
    const parsed = parseFinalAnswer(
      renderTranscript(input({ finalAnswer: "x".repeat(MAX_BLOCK_CHARS + 5) })),
    );
    expect(parsed?.startsWith("x".repeat(MAX_BLOCK_CHARS))).toBe(true);
    expect(parsed).toContain("5 more characters not shown");
  });

  it("is null when there was no answer, no such section, or the answer was cut off", () => {
    expect(parseFinalAnswer(renderTranscript(input({ finalAnswer: undefined })))).toBeNull();
    expect(parseFinalAnswer("# Trial transcript: x\n\n## Prompt\n")).toBeNull();
    const whole = renderTranscript(input({ finalAnswer: "line one\nline two" }));
    expect(parseFinalAnswer(whole.slice(0, whole.indexOf("line two")))).toBeNull();
  });
});
