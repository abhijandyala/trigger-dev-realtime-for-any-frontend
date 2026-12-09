import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createRealtimeClient, RealtimeApiError } from "../src/index.js";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

async function serve(handler: (request: IncomingMessage, response: ServerResponse) => void) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      })
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("browser realtime transport", () => {
  it("uses the upstream run route, protocol headers, preview branch and Electric cursor", async () => {
    let received: { url?: string; headers: IncomingMessage["headers"] } | undefined;
    const baseURL = await serve((request, response) => {
      received = { ...(request.url ? { url: request.url } : {}), headers: request.headers };
      response.setHeader("Content-Type", "application/json");
      response.end('[{"headers":{"control":"up-to-date"}}]');
    });
    const client = createRealtimeClient({
      accessToken: "public_test",
      baseURL: `${baseURL}/`,
      previewBranch: "feature/demo",
    });
    const response = await client.openRunConnection("run_a/b", {
      skipColumns: ["payload", "output"],
      query: new URLSearchParams({ offset: "0_0", handle: "shape_1", live: "true" }),
    });
    expect(await response.json()).toEqual([{ headers: { control: "up-to-date" } }]);
    const url = new URL(received!.url!, baseURL);
    expect(url.pathname).toBe("/realtime/v1/runs/run_a%2Fb");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      offset: "0_0",
      handle: "shape_1",
      live: "true",
      skipColumns: "payload,output",
    });
    expect(received!.headers).toMatchObject({
      authorization: "Bearer public_test",
      "trigger-version": "4.9.0",
      "x-trigger-branch": "feature/demo",
      "x-trigger-electric-version": "1.0.0-beta.1",
      "x-trigger-api-version": "2025-07-16",
    });
  });

  it.each([401, 403])(
    "refreshes once after %s and retains the token for later connections",
    async (status) => {
      const tokens: (string | undefined)[] = [];
      const baseURL = await serve((request, response) => {
        tokens.push(request.headers.authorization);
        response.statusCode = request.headers.authorization === "Bearer old" ? status : 200;
        response.end("[]");
      });
      let refreshes = 0;
      const client = createRealtimeClient({
        accessToken: "old",
        baseURL,
        refreshAccessToken: async () => {
          refreshes++;
          return "new";
        },
      });
      await (await client.openRunConnection("run_test")).text();
      await (await client.openRunConnection("run_test")).text();
      expect(tokens).toEqual(["Bearer old", "Bearer new", "Bearer new"]);
      expect(refreshes).toBe(1);
    }
  );

  it("shares an in-flight mint between clients with the same token owner", async () => {
    let rejected = 0;
    let release!: () => void;
    const bothRejected = new Promise<void>((resolve) => {
      release = resolve;
    });
    const baseURL = await serve((request, response) => {
      if (request.headers.authorization === "Bearer old") {
        response.statusCode = 401;
        if (++rejected === 2) release();
      }
      response.end("[]");
    });
    let refreshes = 0;
    const refreshAccessToken = async () => {
      refreshes++;
      await bothRejected;
      // Keep the mint pending until both HTTP rejection handlers reach it.
      await new Promise((resolve) => setTimeout(resolve, 30));
      return "new";
    };
    const clients = [0, 1].map(() =>
      createRealtimeClient({ accessToken: "old", baseURL, refreshAccessToken })
    );
    await Promise.all(
      clients.map(async (client) => (await client.openRunConnection("run_test")).text())
    );
    expect(refreshes).toBe(1);
  });

  it("stops after the second auth rejection", async () => {
    let attempts = 0;
    let refreshes = 0;
    const baseURL = await serve((_request, response) => {
      attempts++;
      response.writeHead(401).end("secret server details");
    });
    const client = createRealtimeClient({
      accessToken: "old",
      baseURL,
      refreshAccessToken: async () => {
        refreshes++;
        return "new";
      },
    });
    await expect(client.openRunConnection("run_test")).rejects.toMatchObject({
      name: "TriggerApiError",
      status: 401,
    });
    expect(attempts).toBe(2);
    expect(refreshes).toBe(1);
  });

  it.each([401, 429, 500])("propagates HTTP %s without retrying", async (status) => {
    let attempts = 0;
    const baseURL = await serve((_request, response) => {
      attempts++;
      response.writeHead(status).end();
    });
    const client = createRealtimeClient({ accessToken: "token", baseURL });
    await expect(client.openRunConnection("run_test")).rejects.toBeInstanceOf(RealtimeApiError);
    expect(attempts).toBe(1);
  });

  it("clears a rejected refresh so a later connection can recover", async () => {
    const baseURL = await serve((request, response) => {
      response.statusCode = request.headers.authorization === "Bearer old" ? 401 : 200;
      response.end("[]");
    });
    let attempts = 0;
    const client = createRealtimeClient({
      accessToken: "old",
      baseURL,
      refreshAccessToken: async () => {
        if (++attempts === 1) throw new Error("mint unavailable");
        return "new";
      },
    });
    await expect(client.openRunConnection("run_test")).rejects.toThrow("mint unavailable");
    await (await client.openRunConnection("run_test")).text();
    expect(attempts).toBe(2);
  });

  it("aborts an in-flight HTTP request", async () => {
    let connected!: () => void;
    const started = new Promise<void>((resolve) => {
      connected = resolve;
    });
    const baseURL = await serve(() => connected());
    const client = createRealtimeClient({ accessToken: "token", baseURL });
    const controller = new AbortController();
    const request = client.openRunConnection("run_test", { signal: controller.signal });
    const assertion = expect(request).rejects.toMatchObject({ name: "AbortError" });
    await started;
    controller.abort();
    await assertion;
  });

  it("aborts while minting without cancelling another connection's shared refresh", async () => {
    let beginRefresh!: () => void;
    let finishRefresh!: (token: string) => void;
    let bothRejected!: () => void;
    const refreshing = new Promise<void>((resolve) => {
      beginRefresh = resolve;
    });
    const minted = new Promise<string>((resolve) => {
      finishRefresh = resolve;
    });
    const rejected = new Promise<void>((resolve) => {
      bothRejected = resolve;
    });
    let oldRequests = 0;
    const baseURL = await serve((request, response) => {
      if (request.headers.authorization === "Bearer old") {
        response.statusCode = 401;
        if (++oldRequests === 2) bothRejected();
      }
      response.end("[]");
    });
    const client = createRealtimeClient({
      accessToken: "old",
      baseURL,
      refreshAccessToken: () => {
        beginRefresh();
        return minted;
      },
    });
    const controller = new AbortController();
    const first = client.openRunConnection("run_first", { signal: controller.signal });
    const aborted = expect(first).rejects.toMatchObject({ name: "AbortError" });
    await refreshing;
    const second = client.openRunConnection("run_second");
    await rejected;
    controller.abort();
    await aborted;
    finishRefresh("new");
    await (await second).text();
  });

  it("makes no request when already aborted", async () => {
    let requests = 0;
    const baseURL = await serve((_request, response) => {
      requests++;
      response.end();
    });
    const client = createRealtimeClient({ accessToken: "token", baseURL });
    await expect(
      client.openRunConnection("run_test", { signal: AbortSignal.abort() })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(requests).toBe(0);
  });

  it("rejects missing credentials and invalid base URLs before making a request", () => {
    expect(() => createRealtimeClient({ accessToken: " " })).toThrow("Missing accessToken");
    expect(() => createRealtimeClient({ accessToken: "secret\nvalue" })).toThrow(
      "Invalid accessToken"
    );
    for (const baseURL of [
      "ftp://example.test",
      "https://user:password@example.test",
      "https://example.test?q=1",
      "https://example.test/#fragment",
    ]) {
      expect(() => createRealtimeClient({ accessToken: "token", baseURL })).toThrow();
    }
  });
});
