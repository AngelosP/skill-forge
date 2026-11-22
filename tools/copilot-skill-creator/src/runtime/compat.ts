/**
 * What the compatibility spike (milestone M0) was actually run against. `skillforge doctor` compares
 * the live environment with these values; `docs/sdk-compatibility.md` records the evidence behind
 * them. Change a value only after re-running the live smoke tests (`npm run test:live`).
 */
export const VERIFIED = {
  sdk: "1.0.34",
  runtime: "1.0.112",
  protocol: 3,
  nodeMajor: 26,
  platform: "win32",
} as const;

/** Mirrors `engines.node` in package.json; a test keeps the two in step. */
export const SUPPORTED_NODE = "^22.18.0 || ^24.0.0 || >=26.0.0";

/** A capable but inexpensive model: one premium request costs 0.33 on it. */
export const DEFAULT_MODEL = "claude-haiku-4.5";

/**
 * Node 22.18 is the first 22.x that runs `.ts` files without a flag, which the `skillforge` script
 * relies on, so it is the floor for the 22 line.
 */
export function isSupportedNode(version: string): boolean {
  const match = /^v?(\d+)\.(\d+)\.\d+/.exec(version);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return (major === 22 && minor >= 18) || major === 24 || major >= 26;
}
