import { describe, expect, it } from "vitest";
import {
  ActivationObserver,
  assessActivation,
  attestCatalog,
  normalizeInvoked,
} from "../../src/runtime/copilot/activation.ts";
import type {
  ActivatedSkill,
  CatalogEntry,
  FirstToolCall,
  PortEvent,
  RunStatus,
  SkillIdentity,
} from "../../src/runtime/copilot/types.ts";
import { sha256Hex } from "../../src/utils/hash.ts";

const WIN_PATH = "C:\\work\\skills\\my-skill\\SKILL.md";
const identity: SkillIdentity = { name: "my-skill", skillMdPath: WIN_PATH };

function invokedEvent(data: Record<string, unknown> = {}, id = "evt-1"): PortEvent {
  return {
    id,
    timestamp: "2026-01-01T00:00:00.000Z",
    type: "skill.invoked",
    data: {
      name: "my-skill",
      path: WIN_PATH,
      content: "# Body\n",
      allowedTools: [],
      description: "d",
      source: "custom",
      trigger: "agent-invoked",
      model: "m",
      invokedAtTurn: 2,
      ...data,
    },
  };
}

function activation(data: Record<string, unknown> = {}, expected: SkillIdentity | null = identity) {
  return normalizeInvoked(invokedEvent(data), expected, "win32");
}

describe("normalizeInvoked", () => {
  it("reports the fields the runtime sent", () => {
    const a = activation();
    expect(a).toMatchObject({
      name: "my-skill",
      path: WIN_PATH,
      trigger: "agent-invoked",
      source: "custom",
      eventId: "evt-1",
      invokedAtTurn: 2,
      matchesExpected: true,
    });
    expect(a.contentSha256).toBe(sha256Hex("# Body\n"));
  });

  it("matches an extended-length, differently cased Windows path to the expected file", () => {
    const a = activation({ path: "\\\\?\\c:\\WORK\\Skills\\my-skill\\SKILL.md" });
    expect(a.path).toBe("c:\\WORK\\Skills\\my-skill\\SKILL.md");
    expect(a.matchesExpected).toBe(true);
  });

  it("is case-sensitive and does not rewrite paths on POSIX", () => {
    const posix: SkillIdentity = {
      name: "my-skill",
      skillMdPath: "/work/skills/my-skill/SKILL.md",
    };
    const same = normalizeInvoked(
      invokedEvent({ path: "/work/skills/my-skill/SKILL.md" }),
      posix,
      "linux",
    );
    const other = normalizeInvoked(
      invokedEvent({ path: "/WORK/skills/my-skill/SKILL.md" }),
      posix,
      "linux",
    );
    expect(same.matchesExpected).toBe(true);
    expect(other.matchesExpected).toBe(false);
  });

  it("treats a skill with no filesystem identity as unrelated even when the name matches", () => {
    const a = activation({ path: "", source: "sdk" });
    expect(a.path).toBe("");
    expect(a.matchesExpected).toBe(false);
  });

  it("does not match a same-named skill at another path", () => {
    expect(activation({ path: "C:\\other\\my-skill\\SKILL.md" }).matchesExpected).toBe(false);
  });

  it("does not credit either rule when the event names another skill at the expected path", () => {
    const result = assess([activation({ name: "another-skill" })], "completed", identity, false, {
      tool: "skill",
      skill: identity.name,
    });
    expect(result.verdict).toBe("unknown");
    expect(result.firstToolVerdict.verdict).toBe("unknown");
  });

  it("never matches when no skill is expected", () => {
    expect(activation({}, null).matchesExpected).toBe(false);
  });

  it("maps an unrecognised or missing trigger to 'unknown' and a bad turn to null", () => {
    expect(activation({ trigger: "telepathy" }).trigger).toBe("unknown");
    expect(activation({ trigger: undefined }).trigger).toBe("unknown");
    expect(activation({ invokedAtTurn: "4" }).invokedAtTurn).toBeNull();
    expect(activation({ source: undefined }).source).toBe("unknown");
  });

  it("hashes the injected content, so an edited skill gives a different hash", () => {
    expect(activation({ content: "# One" }).contentSha256).not.toBe(
      activation({ content: "# Two" }).contentSha256,
    );
  });
});

describe("ActivationObserver", () => {
  it("collects skill.invoked events in order and ignores every other event type", () => {
    const observer = new ActivationObserver(identity, "win32");
    const noise: PortEvent = {
      id: "n",
      timestamp: "t",
      type: "tool.execution_start",
      data: { toolName: "skill" },
    };
    expect(observer.observe(noise)).toBeNull();
    const first = observer.observe(invokedEvent({}, "a"));
    observer.observe(invokedEvent({ name: "other", path: "C:\\x\\SKILL.md" }, "b"));
    expect(first?.eventId).toBe("a");
    expect(observer.activations.map((a) => a.eventId)).toEqual(["a", "b"]);
  });
});

function assess(
  activations: ActivatedSkill[],
  status: RunStatus,
  expected: SkillIdentity | null = identity,
  contaminated = false,
  firstToolCall: FirstToolCall | null = null,
) {
  return assessActivation({ expected, activations, status, contaminated, firstToolCall });
}

describe("assessActivation", () => {
  it("counts an agent-invoked match as invoked on a completed run", () => {
    const result = assess([activation()], "completed");
    expect(result.verdict).toBe("invoked");
    expect(result.matching).toHaveLength(1);
  });

  it.each<RunStatus>(["failed", "timed_out", "cancelled"])(
    "keeps an observed agent-invoked match as evidence on a %s run",
    (status) => {
      expect(assess([activation()], status).verdict).toBe("invoked");
    },
  );

  it("a missing event on a completed run is a real negative", () => {
    const result = assess([], "completed");
    expect(result.verdict).toBe("not_invoked");
  });

  it.each<RunStatus>(["failed", "timed_out", "cancelled", "blocked"])(
    "a missing event on a %s run is unknown, never a negative",
    (status) => {
      const result = assess([], status);
      expect(result.verdict).toBe("unknown");
      expect(result.reason).toContain(status);
    },
  );

  it.each(["user-invoked", "context-load"] as const)(
    "does not score %s injection as the model choosing the skill",
    (trigger) => {
      const result = assess([activation({ trigger })], "completed");
      expect(result.verdict).toBe("forced");
      expect(result.reason).toContain(trigger);
    },
  );

  it("lets forced dominate when injection and a model call are both present", () => {
    const result = assess(
      [activation({ trigger: "user-invoked" }), activation({ trigger: "agent-invoked" })],
      "completed",
    );
    expect(result.verdict).toBe("forced");
  });

  it.each([undefined, "telepathy"])(
    "reports unknown, never forced or invoked, when the runtime gives trigger %s",
    (trigger) => {
      for (const status of ["completed", "failed"] as const) {
        const result = assess([activation({ trigger })], status);
        expect(result.verdict).toBe("unknown");
        expect(result.reason).toContain("not who initiated it");
        expect(result.matching).toHaveLength(1);
      }
    },
  );

  it("still counts a model call when another event for the skill carries no trigger", () => {
    const result = assess(
      [activation({ trigger: undefined }), activation({ trigger: "agent-invoked" })],
      "completed",
    );
    expect(result.verdict).toBe("invoked");
  });

  it("reports unknown when a different skill was activated", () => {
    const other = activation({
      name: "other-skill",
      path: "C:\\work\\skills\\other-skill\\SKILL.md",
    });
    const result = assess([other], "completed");
    expect(result.verdict).toBe("unknown");
    expect(result.reason).toContain("other-skill");
    expect(result.unrelated).toEqual([other]);
    expect(result.matching).toHaveLength(0);
  });

  it("explains an activation whose path was not reported", () => {
    const result = assess([activation({ path: undefined })], "completed");
    expect(result.verdict).toBe("unknown");
    expect(result.reason).toBe(
      `An unexpected skill ("my-skill") was activated from a different path (no path reported); expected ${WIN_PATH}.`,
    );
  });

  it("reports unknown when a same-named skill ran from a different path", () => {
    const impostor = activation({ path: "C:\\elsewhere\\my-skill\\SKILL.md" });
    const result = assess([impostor], "completed");
    expect(result.verdict).toBe("unknown");
    expect(result.reason).toContain("different path");
  });

  it.each(["agent-invoked", "user-invoked"])(
    "does not count a %s match when the same-named candidate was also activated",
    (trigger) => {
      const baselinePath = "C:\\run\\baseline.snapshot\\my-skill\\SKILL.md";
      const baseline = { name: "my-skill", skillMdPath: baselinePath };
      const right = activation({ path: baselinePath, trigger }, baseline);
      const wrong = activation(
        { path: "C:\\run\\candidate.snapshot\\my-skill\\SKILL.md" },
        baseline,
      );
      const result = assess([right, wrong], "completed", baseline);
      expect(result.verdict).toBe("unknown");
      expect(result.matching).toEqual([right]);
      expect(result.unrelated).toEqual([wrong]);
    },
  );

  it("measures nothing when the catalog was contaminated", () => {
    const result = assess([activation()], "blocked", identity, true);
    expect(result.verdict).toBe("unknown");
    expect(result.reason).toContain("catalog");
  });

  describe("baseline runs with no expected skill", () => {
    it("a clean completed run is not_invoked", () => {
      expect(assess([], "completed", null).verdict).toBe("not_invoked");
    });

    it("any activation proves the baseline was not isolated", () => {
      const result = assess([activation({}, null)], "completed", null);
      expect(result.verdict).toBe("unknown");
      expect(result.reason).toContain("should have none");
    });

    it("an incomplete run says nothing", () => {
      expect(assess([], "timed_out", null).verdict).toBe("unknown");
    });
  });
});

describe("assessActivation, first-tool verdict", () => {
  const skillCall = (skill: string | null = "my-skill"): FirstToolCall => ({
    tool: "skill",
    skill,
  });
  const toolCall = (tool: string): FirstToolCall => ({ tool, skill: null });
  const firstTool = (
    activations: ActivatedSkill[],
    status: RunStatus,
    call: FirstToolCall | null,
    expected: SkillIdentity | null = identity,
    contaminated = false,
  ) => assess(activations, status, expected, contaminated, call);

  it("counts the skill as triggered when the model's first tool call loaded it", () => {
    const result = firstTool([activation()], "completed", skillCall());
    expect(result.firstToolCall).toEqual(skillCall());
    expect(result.firstToolVerdict.verdict).toBe("invoked");
    expect(result.verdict).toBe("invoked");
  });

  it.each<RunStatus>(["timed_out", "failed"])(
    "keeps a first-call load as evidence on a %s run",
    (status) => {
      expect(firstTool([activation()], status, skillCall()).firstToolVerdict.verdict).toBe(
        "invoked",
      );
    },
  );

  it("does not count a skill the model loaded after another tool, even in the same batch", () => {
    const result = firstTool([activation()], "completed", toolCall("glob"));
    expect(result.verdict).toBe("invoked");
    expect(result.firstToolVerdict.verdict).toBe("not_invoked");
    expect(result.firstToolVerdict.reason).toContain('"glob"');
    expect(result.firstToolVerdict.reason).toContain("later");
  });

  it("does not count a late load after the model first probed another skill", () => {
    const result = firstTool([activation()], "completed", skillCall("pptx"));
    expect(result.firstToolVerdict.verdict).toBe("not_invoked");
    expect(result.firstToolVerdict.reason).toContain('"pptx"');
    expect(result.firstToolVerdict.reason).toContain("later");
  });

  it("does not mention a later load when there was none", () => {
    const result = firstTool([], "completed", toolCall("view"));
    expect(result.firstToolVerdict.verdict).toBe("not_invoked");
    expect(result.firstToolVerdict.reason).not.toContain("later");
  });

  it("decides a run that timed out after its first call went to another tool", () => {
    const result = firstTool([], "timed_out", toolCall("glob"));
    expect(result.verdict).toBe("unknown");
    expect(result.firstToolVerdict.verdict).toBe("not_invoked");
  });

  it("scores a completed run with no tool call at all as a negative", () => {
    expect(firstTool([], "completed", null).firstToolVerdict.verdict).toBe("not_invoked");
  });

  it.each<RunStatus>(["timed_out", "failed", "cancelled", "blocked"])(
    "says nothing about a %s run that made no tool call",
    (status) => {
      const result = firstTool([], status, null);
      expect(result.firstToolVerdict.verdict).toBe("unknown");
      expect(result.firstToolVerdict.reason).toContain(status);
    },
  );

  it("is unknown when the model asked for the skill first and the runtime reported no activation", () => {
    for (const status of ["completed", "timed_out"] as const) {
      const result = firstTool([], status, skillCall());
      expect(result.firstToolVerdict.verdict).toBe("unknown");
      expect(result.firstToolVerdict.reason).toContain("no activation");
    }
  });

  it("is unknown when the first call was the skill tool and the skill it named cannot be read", () => {
    const result = firstTool([activation()], "completed", skillCall(null));
    expect(result.firstToolVerdict.verdict).toBe("unknown");
    expect(result.firstToolVerdict.reason).toContain("could not be read");
  });

  it("is unknown when the runtime reported an activation but no tool call was recorded", () => {
    const result = firstTool([activation()], "completed", null);
    expect(result.firstToolVerdict.verdict).toBe("unknown");
  });

  it("keeps the any-time verdict where that verdict does not depend on order", () => {
    const keeps = [
      firstTool([activation()], "completed", skillCall(), identity, true),
      firstTool([activation({ trigger: "user-invoked" })], "completed", toolCall("glob")),
      firstTool([], "completed", toolCall("glob"), null),
      firstTool([activation({}, null)], "completed", skillCall(), null),
      firstTool([activation({ trigger: "telepathy" })], "completed", skillCall()),
      firstTool(
        [activation({ path: "C:\\elsewhere\\my-skill\\SKILL.md" })],
        "completed",
        skillCall(),
      ),
    ];
    expect(keeps.map((r) => r.verdict)).toEqual([
      "unknown",
      "forced",
      "not_invoked",
      "unknown",
      "unknown",
      "unknown",
    ]);
    for (const result of keeps) {
      expect(result.firstToolVerdict).toEqual({ verdict: result.verdict, reason: result.reason });
    }
  });
});

function entry(overrides: Partial<CatalogEntry> = {}): CatalogEntry {
  return {
    name: "my-skill",
    description: "d",
    path: WIN_PATH,
    source: "custom",
    enabled: true,
    userInvocable: true,
    ...overrides,
  };
}

describe("attestCatalog", () => {
  it("accepts exactly the expected set", () => {
    const result = attestCatalog([identity], [entry()], "win32");
    expect(result.ok).toBe(true);
    expect(result.problems).toEqual([]);
  });

  it("accepts an empty catalog when nothing is expected (a clean baseline)", () => {
    expect(attestCatalog([], [], "win32").ok).toBe(true);
  });

  it("normalises extended-length and case differences on Windows", () => {
    const result = attestCatalog(
      [identity],
      [entry({ path: "\\\\?\\c:\\WORK\\skills\\my-skill\\skill.md" })],
      "win32",
    );
    expect(result.ok).toBe(true);
    expect(result.actual[0]?.path).toBe("c:\\WORK\\skills\\my-skill\\skill.md");
  });

  it("flags a missing expected skill", () => {
    const result = attestCatalog([identity], [], "win32");
    expect(result.ok).toBe(false);
    expect(result.problems[0]).toContain("not in the runtime catalog");
  });

  it("flags a same-named skill loaded from another path", () => {
    const result = attestCatalog(
      [identity],
      [entry({ path: "C:\\other\\my-skill\\SKILL.md" })],
      "win32",
    );
    expect(result.ok).toBe(false);
    expect(result.problems.join(" ")).toContain("not the expected");
  });

  it("flags a disabled skill", () => {
    const result = attestCatalog([identity], [entry({ enabled: false })], "win32");
    expect(result.ok).toBe(false);
    expect(result.problems.join(" ")).toContain("disabled");
  });

  it("flags any extra skill, such as a built-in that would contaminate a baseline", () => {
    const builtin = entry({
      name: "pr-stack",
      path: "\\\\?\\C:\\runtime\\skills\\pr-stack\\SKILL.md",
      source: "builtin",
    });
    const withExtra = attestCatalog([identity], [entry(), builtin], "win32");
    expect(withExtra.ok).toBe(false);
    expect(withExtra.problems.join(" ")).toContain('Unexpected skill "pr-stack"');
    const baseline = attestCatalog([], [builtin], "win32");
    expect(baseline.ok).toBe(false);
    expect(baseline.problems).toHaveLength(1);
  });

  it("reports every problem, not just the first", () => {
    const result = attestCatalog(
      [identity],
      [entry({ name: "stranger", path: "C:\\x\\SKILL.md" })],
      "win32",
    );
    expect(result.problems).toHaveLength(2);
  });

  it("is case-sensitive on POSIX", () => {
    const posix: SkillIdentity = { name: "my-skill", skillMdPath: "/work/my-skill/SKILL.md" };
    expect(attestCatalog([posix], [entry({ path: "/work/my-skill/SKILL.md" })], "linux").ok).toBe(
      true,
    );
    expect(attestCatalog([posix], [entry({ path: "/WORK/my-skill/SKILL.md" })], "linux").ok).toBe(
      false,
    );
  });
});
