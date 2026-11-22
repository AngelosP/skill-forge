import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { classifyError } from "../../src/runtime/copilot/runner.ts";
import {
  adaptPermissionHandler,
  readErrorFields,
  readPackageVersion,
  readSdkVersion,
  toPortError,
  toPortEvent,
} from "../../src/runtime/copilot/sdk-adapt.ts";
import { PortError } from "../../src/runtime/copilot/types.ts";

/** Mirrors the JSON-RPC error the SDK throws when a completion request fails. */
class FakeResponseError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(code: number, message: string, data: unknown) {
    super(message);
    this.name = "ResponseError";
    this.code = code;
    this.data = data;
  }
}

/** Mirrors the plain Error the SDK builds from a `session.error` event on its fallback path. */
function sessionError(message: string, data: Record<string, unknown>): Error {
  return Object.assign(new Error(message), { data: { message, ...data } });
}

describe("readErrorFields", () => {
  it("reads classification from the thrown error's data", () => {
    expect(
      readErrorFields({
        data: { errorType: "rate_limit", errorCode: "user_global_rate_limited", statusCode: 429 },
      }),
    ).toEqual({ errorType: "rate_limit", errorCode: "user_global_rate_limited", statusCode: 429 });
  });

  it("also reads a bare session.error payload", () => {
    expect(readErrorFields({ errorType: "quota", message: "out of quota" })).toMatchObject({
      errorType: "quota",
    });
  });

  it("ignores wrong types and empty strings", () => {
    expect(readErrorFields({ data: { errorType: 7, errorCode: "", statusCode: "429" } })).toEqual(
      {},
    );
  });

  it.each([undefined, null, 5, "boom", []])("tolerates %j", (value) => {
    expect(readErrorFields(value)).toEqual({});
  });

  it("never throws, even for a hostile object", () => {
    const hostile = {
      get data(): never {
        throw new Error("getter exploded");
      },
    };
    expect(readErrorFields(hostile)).toEqual({});
  });
});

describe("toPortError", () => {
  it("keeps the runtime's classification from a session.error failure", () => {
    const error = toPortError(
      sessionError("Rate limited", {
        errorType: "rate_limit",
        errorCode: "rate_limited",
        statusCode: 429,
      }),
    );
    expect(error).toBeInstanceOf(PortError);
    expect(error).toMatchObject({
      kind: "session-error",
      errorType: "rate_limit",
      errorCode: "rate_limited",
      statusCode: 429,
      message: "Rate limited",
    });
  });

  it("reads the same fields from a JSON-RPC response error", () => {
    const error = toPortError(
      new FakeResponseError(-32603, "Not signed in", {
        errorType: "authentication",
        stack: "at …",
        completionEventId: "evt-9",
      }),
    );
    expect(error).toMatchObject({ kind: "session-error", errorType: "authentication" });
  });

  it.each([
    "Timeout after 60000ms waiting for session.idle",
    "Timeout after 5000ms waiting for response completion",
  ])("recognizes the SDK timeout %j", (message) => {
    expect(toPortError(new Error(message)).kind).toBe("timeout");
  });

  it.each([
    "The requested run was aborted before completion.",
    "The requested run was aborted before a structured result was completed.",
  ])("recognizes the SDK abort %j", (message) => {
    expect(toPortError(new Error(message)).kind).toBe("aborted");
  });

  it("returns an existing PortError unchanged", () => {
    const original = new PortError("x", { kind: "timeout" });
    expect(toPortError(original)).toBe(original);
  });

  it("wraps non-Error throwables", () => {
    expect(toPortError("plain string")).toMatchObject({ kind: "other", message: "plain string" });
    expect(toPortError(42).message).toBe("42");
  });

  it("falls back to an observed session.error only when it is plainly the same failure", () => {
    const observed = { errorType: "quota", errorCode: "quota_exceeded", message: "Quota exceeded" };
    expect(toPortError(new Error("Quota exceeded"), observed)).toMatchObject({
      kind: "session-error",
      errorType: "quota",
      errorCode: "quota_exceeded",
    });
    expect(toPortError(new Error("Session is disconnected"), observed)).toMatchObject({
      kind: "other",
      errorType: undefined,
    });
  });

  it("prefers the error's own classification over an observed one", () => {
    const error = toPortError(sessionError("Denied", { errorType: "authorization" }), {
      errorType: "quota",
      message: "Denied",
    });
    expect(error.errorType).toBe("authorization");
  });

  it("does not let a timeout message be relabelled by an observed session error", () => {
    const error = toPortError(new Error("Timeout after 100ms waiting for session.idle"), {
      errorType: "rate_limit",
      message: "Timeout after 100ms waiting for session.idle",
    });
    expect(error.kind).toBe("timeout");
  });
});

describe("toPortError feeds the runner's classification", () => {
  it.each([
    ["authentication", "blocked", "AUTH_MISSING"],
    ["authorization", "blocked", "POLICY_BLOCKED"],
    ["policy", "blocked", "POLICY_BLOCKED"],
    ["quota", "blocked", "QUOTA_EXCEEDED"],
    ["rate_limit", "blocked", "RATE_LIMITED"],
    ["context_limit", "failed", "SDK_ERROR"],
    ["query", "failed", "SDK_ERROR"],
  ] as const)("%s", (errorType, status, code) => {
    const { status: actual, failure } = classifyError(
      toPortError(new FakeResponseError(-32603, "failed", { errorType })),
    );
    expect(actual).toBe(status);
    expect(failure.code).toBe(code);
  });

  // Both messages below were captured from a real runtime (SDK 1.0.34, runtime 1.0.112).
  describe("failures observed against a live runtime", () => {
    it("bad credentials: session.create rejects with data null, so only the message identifies it", () => {
      const real = new FakeResponseError(
        -32603,
        "Request session.create failed with message: Authentication failed: Failed to validate SDK token (401): GitHub returned: Bad credentials",
        null,
      );
      const port = toPortError(real);
      expect(port.errorType).toBeUndefined();
      expect(classifyError(port)).toMatchObject({
        status: "blocked",
        failure: { code: "AUTH_MISSING" },
      });
    });

    const modelMessage = 'Execution failed: Model "no-such-model-xyz" is not available.';
    it.each([
      [
        "a completion error carrying data",
        new FakeResponseError(-32603, modelMessage, { errorType: "query", message: modelMessage }),
      ],
      ["a session.error on the fallback path", sessionError(modelMessage, { errorType: "query" })],
    ])("unsupported model arrives as errorType query (%s)", (_name, real) => {
      const port = toPortError(real);
      expect(port.errorType).toBe("query");
      expect(classifyError(port)).toMatchObject({
        status: "blocked",
        failure: { code: "MODEL_UNAVAILABLE" },
      });
    });

    it.each([
      'Model "gpt-4.1" is not available.',
      "Model not found: claude-haiku-9",
      "The requested model is not supported for this account.",
      "Invalid model: gpt-nope",
      "Unsupported model 'x'",
    ])("recognises the model being unavailable: %s", (message) => {
      expect(classifyError(new Error(message)).failure.code).toBe("MODEL_UNAVAILABLE");
    });

    it.each([
      "Unknown error while streaming the model response",
      "Failed to load model catalog: unknown error",
      "Invalid request: the multi-model router returned an invalid response",
    ])("does not blame the model for an unrelated failure: %s", (message) => {
      expect(classifyError(new Error(message))).toMatchObject({
        status: "failed",
        failure: { code: "SDK_ERROR" },
      });
    });
  });

  it("maps the SDK's timeout and abort messages to timed_out and cancelled", () => {
    expect(
      classifyError(toPortError(new Error("Timeout after 1ms waiting for session.idle"))).status,
    ).toBe("timed_out");
    expect(
      classifyError(toPortError(new Error("The requested run was aborted before completion.")))
        .status,
    ).toBe("cancelled");
  });
});

describe("adaptPermissionHandler", () => {
  const request = { kind: "read", path: "x" };

  it("passes an explicit single-use approval through", async () => {
    const handler = adaptPermissionHandler(() => ({ kind: "approve-once" }));
    expect(await handler(request)).toEqual({ kind: "approve-once" });
  });

  it("keeps a rejection's feedback", async () => {
    const handler = adaptPermissionHandler(() => ({ kind: "reject", feedback: "no shell" }));
    expect(await handler(request)).toEqual({ kind: "reject", feedback: "no shell" });
  });

  it("supplies feedback for a bare rejection", async () => {
    const handler = adaptPermissionHandler(() => ({ kind: "reject" }));
    const result = await handler(request);
    expect(result).toMatchObject({ kind: "reject" });
  });

  it("rejects anything that is not an approval, including broader grants", async () => {
    for (const kind of ["approve-for-session", "approve-permanently", "no-result", "bogus"]) {
      const handler = adaptPermissionHandler(() => ({ kind }) as never);
      expect((await handler(request)).kind, kind).toBe("reject");
    }
    const undefinedResult = adaptPermissionHandler(() => undefined as never);
    expect((await undefinedResult(request)).kind).toBe("reject");
  });

  it("rejects when the callback throws or rejects", async () => {
    const throwing = adaptPermissionHandler(() => {
      throw new Error("boom");
    });
    expect((await throwing(request)).kind).toBe("reject");
    const rejecting = adaptPermissionHandler(async () => {
      throw new Error("boom");
    });
    expect((await rejecting(request)).kind).toBe("reject");
  });
});

describe("toPortEvent", () => {
  it("keeps the envelope and payload intact", () => {
    const data = { name: "stock-level-report", trigger: "agent-invoked" };
    const event = toPortEvent({
      id: "e1",
      timestamp: "2026-01-01T00:00:00.000Z",
      type: "skill.invoked",
      parentId: null,
      ephemeral: true,
      agentId: "sub-1",
      data,
    });
    expect(event).toEqual({
      id: "e1",
      timestamp: "2026-01-01T00:00:00.000Z",
      type: "skill.invoked",
      parentId: null,
      ephemeral: true,
      agentId: "sub-1",
      data,
    });
    expect(event.data).toBe(data);
  });

  it("omits optional envelope fields that are absent", () => {
    const event = toPortEvent({ id: "e2", timestamp: "t", type: "session.idle", data: {} });
    expect(Object.keys(event).sort()).toEqual(["data", "id", "timestamp", "type"]);
  });

  it("survives malformed events", () => {
    expect(toPortEvent(null)).toMatchObject({ id: "", type: "unknown", data: {} });
    expect(toPortEvent({ type: "x", data: "not-an-object" }).data).toEqual({});
  });
});

describe("readPackageVersion", () => {
  it("reports the installed SDK version, which must equal the exact pin", () => {
    const manifest = JSON.parse(
      readFileSync(path.resolve(import.meta.dirname, "..", "..", "package.json"), "utf8"),
    ) as { dependencies: Record<string, string> };
    expect(readSdkVersion()).toBe(manifest.dependencies["@github/copilot-sdk"]);
  });

  it("returns null for a package that cannot be resolved", () => {
    expect(readPackageVersion("definitely-not-installed-skillforge")).toBeNull();
  });
});
