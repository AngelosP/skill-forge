import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_MODEL,
  isSupportedNode,
  SUPPORTED_NODE,
  VERIFIED,
} from "../../src/runtime/compat.ts";
import { readSdkVersion } from "../../src/runtime/copilot/sdk-adapt.ts";

describe("isSupportedNode", () => {
  it.each([
    ["26.13.1", true],
    ["v26.13.1", true],
    ["26.0.0", true],
    ["27.0.0", true],
    ["24.0.0", true],
    ["24.12.3", true],
    ["22.18.0", true],
    ["22.22.1", true],
    ["22.17.9", false],
    ["22.12.0", false],
    ["23.6.0", false],
    ["25.9.0", false],
    ["20.19.0", false],
    ["", false],
    ["latest", false],
  ])("%s -> %s", (version, supported) => {
    expect(isSupportedNode(version)).toBe(supported);
  });
});

describe("what was verified stays in step with what is installed and declared", () => {
  it("matches package.json and the installed SDK, so a bump cannot slip in unverified", async () => {
    const manifest = JSON.parse(
      await readFile(new URL("../../package.json", import.meta.url), "utf8"),
    ) as { engines: { node: string }; dependencies: Record<string, string> };

    expect(manifest.engines.node).toBe(SUPPORTED_NODE);
    expect(manifest.dependencies["@github/copilot-sdk"]).toBe(VERIFIED.sdk);
    expect(readSdkVersion()).toBe(VERIFIED.sdk);
    expect(DEFAULT_MODEL).toMatch(/^[a-z0-9.-]+$/);
  });
});
