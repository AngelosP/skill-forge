import type { SurfaceAttestation, SurfaceSnapshot } from "../copilot/types.ts";

/**
 * MCP servers the runtime starts by itself on a session's first turn, even in `mode: "empty"`,
 * with the signed-in user's GitHub identity, and whose usage guidance it then adds to the system
 * prompt. Every session disables them so a with/without comparison measures the skill and nothing
 * else. The list is checked after each run, so a server this list misses fails the run loudly.
 */
export const DISABLED_MCP_SERVERS: readonly string[] = ["github-mcp-server"];

/** The only MCP states that mean the server is not running for the session. */
const INACTIVE_MCP_STATUSES: ReadonlySet<string> = new Set(["disabled", "not_configured"]);

/**
 * Judges what a session can reach against the isolation policy: every offered tool must be one the
 * run asked for (the runtime adds `skill` itself only when skills exist, which is within the set),
 * and no MCP server may be running. An unreadable fact never counts as a violation, but it keeps
 * `ok` at null so a caller can tell "verified" from "could not check".
 */
export function assessSurface(
  snapshot: SurfaceSnapshot,
  allowedTools: readonly string[],
): SurfaceAttestation {
  const problems: string[] = [];

  if (snapshot.tools !== null) {
    const allowed = new Set(allowedTools);
    const extra = snapshot.tools.filter((name) => !allowed.has(name)).sort();
    if (extra.length > 0) {
      problems.push(
        `The session offers tools outside the allowed set (${[...allowedTools].join(", ")}): ${extra.join(", ")}.`,
      );
    }
  }

  if (snapshot.mcpServers !== null) {
    for (const server of snapshot.mcpServers) {
      if (!INACTIVE_MCP_STATUSES.has(server.status)) {
        problems.push(
          `MCP server "${server.name}" is ${server.status}${server.source ? ` (source ${server.source})` : ""}; an isolated session must have none running.`,
        );
      }
    }
  }

  const complete = snapshot.tools !== null && snapshot.mcpServers !== null;
  return {
    ok: problems.length > 0 ? false : complete ? true : null,
    tools: snapshot.tools,
    mcpServers: snapshot.mcpServers,
    problems,
  };
}
