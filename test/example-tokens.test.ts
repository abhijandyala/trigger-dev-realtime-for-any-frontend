import { beforeEach, describe, expect, it, vi } from "vitest";
import { auth, configure } from "@trigger.dev/sdk";
import { mintDemoToken } from "../examples/sveltekit/src/lib/server/tokens.js";

vi.mock("@trigger.dev/sdk", () => ({
  configure: vi.fn(),
  auth: {
    createPublicToken: vi.fn(async () => "read-token"),
    createTriggerPublicToken: vi.fn(async () => "one-time-trigger-token"),
  },
}));

beforeEach(() => vi.clearAllMocks());

describe("demo token boundary", () => {
  it("limits reads to the server-owned session tag and expires them", async () => {
    expect(await mintDemoToken({ tag: "demo:session" }, { kind: "read" }, "server-secret")).toEqual(
      { accessToken: "read-token", tag: "demo:session" }
    );
    expect(configure).toHaveBeenCalledWith({ secretKey: "server-secret" });
    expect(auth.createPublicToken).toHaveBeenCalledExactlyOnceWith({
      scopes: { read: { tags: ["demo:session"] } },
      expirationTime: "15m",
    });
    expect(auth.createTriggerPublicToken).not.toHaveBeenCalled();
  });

  it.each(["browser-progress", "browser-llm"])(
    "mints a short-lived one-time token for %s",
    async (taskId) => {
      expect(
        await mintDemoToken({ tag: "demo:session" }, { kind: "trigger", taskId }, "secret")
      ).toEqual({ accessToken: "one-time-trigger-token", tag: "demo:session" });
      expect(auth.createTriggerPublicToken).toHaveBeenCalledExactlyOnceWith(taskId, {
        expirationTime: "5m",
      });
      expect(auth.createPublicToken).not.toHaveBeenCalled();
    }
  );

  it.each([{}, { kind: "admin" }, { kind: "trigger", taskId: "unrelated-task" }])(
    "rejects unsupported requests before minting a token: %j",
    async (request) => {
      await expect(mintDemoToken({ tag: "demo:session" }, request, "secret")).rejects.toThrow(
        "Unsupported token request"
      );
      expect(auth.createPublicToken).not.toHaveBeenCalled();
      expect(auth.createTriggerPublicToken).not.toHaveBeenCalled();
    }
  );

  it("propagates mint failures instead of returning invalid credentials", async () => {
    vi.mocked(auth.createPublicToken).mockRejectedValueOnce(new Error("Unavailable"));
    await expect(
      mintDemoToken({ tag: "demo:session" }, { kind: "read" }, "secret")
    ).rejects.toThrow("Unavailable");
  });
});
