import type { SystemMessageConfig } from "@github/copilot-sdk";
import { describe, expect, it, vi } from "vitest";
import { createSdkPort } from "../../src/runtime/copilot/sdk-port.ts";

const sdk = vi.hoisted(() => ({
  clientOptions: undefined as unknown,
  sessionConfig: undefined as { systemMessage?: SystemMessageConfig } | undefined,
}));

// Records what the port hands the SDK; everything else in the SDK stays real.
vi.mock("@github/copilot-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@github/copilot-sdk")>();
  class RecordingClient {
    constructor(options: unknown) {
      sdk.clientOptions = options;
    }
    async createSession(config: { systemMessage?: SystemMessageConfig }) {
      sdk.sessionConfig = config;
      return { sessionId: "recorded-session" };
    }
  }
  return { ...actual, CopilotClient: RecordingClient };
});

type ModeRule = (
  this: { options: unknown },
  supplied: SystemMessageConfig | undefined,
) => SystemMessageConfig | undefined;

describe("the SDK port's sessions", () => {
  it("keep the system prompt's environment context, which tells the model its working directory", async () => {
    const workingDirectory = "C:\\sandbox\\run-1\\ws";
    const port = createSdkPort({
      runtimeHomeDir: "C:\\sandbox\\run-1\\home",
      workingDirectory,
      env: {},
    });
    await port.createSession({
      model: "test-model",
      workingDirectory,
      availableTools: ["view"],
      skillDirectories: [],
      disabledMcpServers: [],
      onPermissionRequest: () => ({ kind: "reject" }),
      onEvent: () => undefined,
    });

    // Apply the SDK's own mode rule to what the port sent. In "empty" mode it strips
    // environment_context unless the app has taken control of that section.
    const { CopilotClient } =
      await vi.importActual<typeof import("@github/copilot-sdk")>("@github/copilot-sdk");
    const applyModeRule = Reflect.get(
      CopilotClient.prototype,
      "getSystemMessageConfigForMode",
    ) as ModeRule;
    expect(
      typeof applyModeRule,
      "CopilotClient.prototype.getSystemMessageConfigForMode (private in SDK 1.0.34) is gone: re-check docs/sdk-compatibility.md row 26",
    ).toBe("function");
    // The premise: without the port's claim, this client's mode strips the section here.
    expect(applyModeRule.call({ options: sdk.clientOptions }, undefined)).toMatchObject({
      mode: "customize",
      sections: { environment_context: { action: "remove" } },
    });

    const sent = applyModeRule.call(
      { options: sdk.clientOptions },
      sdk.sessionConfig?.systemMessage,
    );
    expect(sent, "the system message the SDK sends").toMatchObject({
      mode: "customize",
      sections: { environment_context: { action: "preserve" } },
    });
  });
});
