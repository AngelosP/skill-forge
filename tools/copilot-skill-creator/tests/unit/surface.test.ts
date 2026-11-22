import { describe, expect, it } from "vitest";
import type { McpServerState } from "../../src/runtime/copilot/types.ts";
import { assessSurface } from "../../src/runtime/isolation/surface.ts";

const ALLOWED = ["skill", "view", "glob", "grep"] as const;
const disabled: McpServerState = {
  name: "github-mcp-server",
  status: "disabled",
  source: "builtin",
};

describe("assessSurface: a session that honors the policy", () => {
  it("is verified when every offered tool was asked for and every MCP server is off", () => {
    const attestation = assessSurface(
      { tools: ["view", "glob", "grep"], mcpServers: [disabled] },
      ALLOWED,
    );
    expect(attestation).toEqual({
      ok: true,
      tools: ["view", "glob", "grep"],
      mcpServers: [disabled],
      problems: [],
    });
  });

  it("accepts a session with no MCP servers at all", () => {
    expect(assessSurface({ tools: ["skill", "view"], mcpServers: [] }, ALLOWED).ok).toBe(true);
  });

  it.each(["disabled", "not_configured"])(
    "treats an MCP server that is %s as not running",
    (status) => {
      const server = { name: "x", status, source: null };
      expect(assessSurface({ tools: [], mcpServers: [server] }, ALLOWED).ok).toBe(true);
    },
  );
});

describe("assessSurface: a session that does not", () => {
  it("names the tools that were offered beyond the allowed set, in a stable order", () => {
    const attestation = assessSurface(
      { tools: ["view", "web_fetch", "powershell"], mcpServers: [] },
      ALLOWED,
    );
    expect(attestation.ok).toBe(false);
    expect(attestation.problems).toHaveLength(1);
    expect(attestation.problems[0]).toContain("powershell, web_fetch");
    expect(attestation.problems[0]).toContain("skill, view, glob, grep");
  });

  it.each(["connected", "pending", "failed", "needs-auth", "stopped"])(
    "rejects an MCP server that is %s",
    (status) => {
      const attestation = assessSurface(
        { tools: [], mcpServers: [{ name: "github-mcp-server", status, source: "builtin" }] },
        ALLOWED,
      );
      expect(attestation.ok).toBe(false);
      expect(attestation.problems[0]).toContain(`"github-mcp-server" is ${status}`);
      expect(attestation.problems[0]).toContain("builtin");
    },
  );

  it("reports every problem, not just the first", () => {
    const attestation = assessSurface(
      {
        tools: ["powershell"],
        mcpServers: [
          { name: "a", status: "connected", source: null },
          { name: "b", status: "pending", source: null },
        ],
      },
      ALLOWED,
    );
    expect(attestation.problems).toHaveLength(3);
  });
});

describe("assessSurface: what the runtime would not say", () => {
  it("is not verified, and not a violation, when a fact is unreadable", () => {
    expect(assessSurface({ tools: null, mcpServers: [disabled] }, ALLOWED)).toMatchObject({
      ok: null,
      problems: [],
    });
    expect(assessSurface({ tools: ["view"], mcpServers: null }, ALLOWED)).toMatchObject({
      ok: null,
      problems: [],
    });
    expect(assessSurface({ tools: null, mcpServers: null }, ALLOWED)).toMatchObject({
      ok: null,
      problems: [],
    });
  });

  it("still reports a violation in the half that was readable", () => {
    const attestation = assessSurface({ tools: ["powershell"], mcpServers: null }, ALLOWED);
    expect(attestation.ok).toBe(false);
    expect(attestation.mcpServers).toBeNull();
  });
});
