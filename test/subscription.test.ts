import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import SuperJSON from "superjson";
import { createRealtimeClient } from "../src/index.js";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

async function serve(
  handler: (request: IncomingMessage, response: ServerResponse, url: URL) => void
) {
  const server = createServer((request, response) =>
    handler(request, response, new URL(request.url!, "http://localhost"))
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      })
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const upToDate = { headers: { control: "up-to-date" } };
function change(
  value: Record<string, unknown>,
  operation = "insert",
  key = '"public"."TaskRun"/1'
) {
  return { key, headers: { operation }, value };
}
function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "internal_1",
    friendlyId: "run_1",
    taskIdentifier: "progress",
    status: "EXECUTING",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:01.000Z",
    payload: '{"name":"Ada"}',
    payloadType: "application/json",
    metadata: '{"progress":10}',
    metadataType: "application/json",
    ...overrides,
  };
}
function reply(
  response: ServerResponse,
  messages: unknown[],
  offset: string,
  live = true,
  handle = "shape_1"
) {
  response.writeHead(200, {
    "content-type": "application/json",
    "electric-handle": handle,
    "electric-cursor": "cursor_1",
    "electric-offset": offset,
    "electric-schema": JSON.stringify({}),
    ...(live ? { "electric-up-to-date": "true" } : {}),
  });
  response.end(JSON.stringify(messages));
}

function client(baseURL: string) {
  return createRealtimeClient({ accessToken: "public_test", baseURL });
}

describe("Electric run subscriptions", () => {
  it("merges partial rows across chunks and emits in key order only when up to date", async () => {
    const cursors: string[] = [];
    const baseURL = await serve((_request, response, url) => {
      const offset = url.searchParams.get("offset")!;
      cursors.push(offset);
      if (offset === "-1")
        reply(
          response,
          [change(row()), change(row({ friendlyId: "run_2" }), "insert", "second")],
          "0_0",
          false
        );
      else if (offset === "0_0")
        reply(response, [change({ metadata: '{"progress":20}' }, "update"), upToDate], "0_1");
      else if (offset === "0_1")
        reply(
          response,
          [
            change(
              {
                status: "COMPLETED_SUCCESSFULLY",
                completedAt: "2026-01-01T00:01:00Z",
                output: '{"ok":true}',
                outputType: "application/json",
              },
              "update"
            ),
            upToDate,
          ],
          "0_2"
        );
      // Leave any speculative/live request pending until cancellation.
    });
    const updates: string[] = [];
    const onComplete = vi.fn();
    const subscription = client(baseURL).subscribeToRun("run_1", {
      onUpdate: async (run) => {
        await Promise.resolve();
        updates.push(`${run.id}:${run.metadata?.progress}`);
      },
      onComplete,
    });
    const runs = [];
    for await (const run of subscription) runs.push(run);
    expect(updates).toEqual(["run_1:20", "run_2:10", "run_1:20"]);
    expect(runs.map((run) => run.id)).toEqual(["run_1", "run_2", "run_1"]);
    expect(runs[2]).toMatchObject({
      status: "COMPLETED",
      isSuccess: true,
      isCompleted: true,
      output: { ok: true },
      payload: { name: "Ada" },
      tags: [],
    });
    expect(runs[0]!.createdAt).toBeInstanceOf(Date);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(cursors.slice(0, 3)).toEqual(["-1", "0_0", "0_1"]);
    subscription.unsubscribe();
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it.each(["tag", "batch"])(
    "keeps a %s feed open after one run completes and forwards filters",
    async (kind) => {
      let captured!: URL;
      const baseURL = await serve((_request, response, url) => {
        captured = url;
        if (url.searchParams.get("offset") === "-1")
          reply(
            response,
            [
              change(
                row({ status: "COMPLETED_SUCCESSFULLY", completedAt: "2026-01-01T00:01:00Z" })
              ),
              upToDate,
            ],
            "0_0"
          );
      });
      const onUpdate = vi.fn();
      const onComplete = vi.fn();
      const api = client(baseURL);
      const options = {
        skipColumns: ["payload", "output"] as ("payload" | "output")[],
        onUpdate,
        onComplete,
      };
      const subscription =
        kind === "tag"
          ? api.subscribeToRunsWithTag(["user:1", "team:2"], { ...options, createdAt: "1h" })
          : api.subscribeToBatch("batch_a/b", options);
      await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
      expect(onComplete).not.toHaveBeenCalled();
      expect(captured.pathname).toBe(
        kind === "tag" ? "/realtime/v1/runs" : "/realtime/v1/batches/batch_a%2Fb"
      );
      expect(captured.searchParams.get("skipColumns")).toBe("payload,output");
      if (kind === "tag") {
        expect(captured.searchParams.get("tags")).toBe("user:1,team:2");
        expect(captured.searchParams.get("createdAt")).toBe("1h");
      }
      subscription.unsubscribe();
      subscription.unsubscribe();
      expect(onComplete).toHaveBeenCalledTimes(1);
    }
  );

  it("supports opting out of single-run completion and cancels a pending iterator read", async () => {
    const baseURL = await serve((_request, response, url) => {
      if (url.searchParams.get("offset") === "-1")
        reply(
          response,
          [change(row({ completedAt: "2026-01-01T00:01:00Z", status: "CANCELED" })), upToDate],
          "0_0"
        );
    });
    const subscription = client(baseURL).subscribeToRun("run_1", { stopOnCompletion: false });
    const iterator = subscription[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toMatchObject({ isCancelled: true });
    const pending = iterator.next();
    subscription.unsubscribe();
    expect(await pending).toEqual({ done: true, value: undefined });
  });

  it("aborts a live HTTP request, closes the iterator and removes the signal listener", async () => {
    let connected!: () => void;
    let disconnected!: () => void;
    const started = new Promise<void>((resolve) => {
      connected = resolve;
    });
    const stopped = new Promise<void>((resolve) => {
      disconnected = resolve;
    });
    const baseURL = await serve((request) => {
      request.on("close", disconnected);
      connected();
    });
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const onError = vi.fn();
    const onComplete = vi.fn();
    const subscription = client(baseURL).subscribeToRun("run_1", {
      signal: controller.signal,
      onError,
      onComplete,
    });
    const iterator = subscription[Symbol.asyncIterator]();
    const pending = iterator.next();
    await started;
    controller.abort();
    expect(await pending).toEqual({ done: true, value: undefined });
    await stopped;
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("does not connect for an already-aborted signal", async () => {
    let requests = 0;
    const baseURL = await serve(() => {
      requests++;
    });
    const subscription = client(baseURL).subscribeToRun("run_1", { signal: AbortSignal.abort() });
    for await (const _run of subscription) throw new Error("Unexpected update");
    expect(requests).toBe(0);
  });

  it("breaking iteration unsubscribes and closes the live connection", async () => {
    const baseURL = await serve((_request, response, url) => {
      if (url.searchParams.get("offset") === "-1")
        reply(response, [change(row()), upToDate], "0_0");
    });
    const onComplete = vi.fn();
    const subscription = client(baseURL).subscribeToRun("run_1", { onComplete });
    for await (const _run of subscription) break;
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403])(
    "refreshes after HTTP %s on a live poll and reconnects with the same cursor",
    async (status) => {
      const attempts: {
        offset: string | null;
        token: string | undefined;
        handle: string | null;
      }[] = [];
      const baseURL = await serve((request, response, url) => {
        const offset = url.searchParams.get("offset");
        attempts.push({
          offset,
          token: request.headers.authorization,
          handle: url.searchParams.get("handle"),
        });
        if (offset === "-1") reply(response, [change(row()), upToDate], "0_0");
        else if (request.headers.authorization === "Bearer old") response.writeHead(status).end();
        else
          reply(
            response,
            [
              change(
                { status: "COMPLETED_SUCCESSFULLY", completedAt: "2026-01-01T00:01:00Z" },
                "update"
              ),
              upToDate,
            ],
            "0_1"
          );
      });
      const refreshAccessToken = vi.fn(async () => "new");
      const api = createRealtimeClient({ accessToken: "old", baseURL, refreshAccessToken });
      const runs = [];
      for await (const run of api.subscribeToRun("run_1")) runs.push(run);
      expect(runs.map((run) => run.status)).toEqual(["EXECUTING", "COMPLETED"]);
      expect(refreshAccessToken).toHaveBeenCalledTimes(1);
      expect(attempts.slice(0, 3)).toEqual([
        { offset: "-1", handle: null, token: "Bearer old" },
        { offset: "0_0", handle: "shape_1", token: "Bearer old" },
        { offset: "0_0", handle: "shape_1", token: "Bearer new" },
      ]);
    }
  );

  it("reports repeated auth rejection once to callbacks and the iterator", async () => {
    let attempts = 0;
    const baseURL = await serve((_request, response) => {
      attempts++;
      response.writeHead(401).end();
    });
    const refreshAccessToken = vi.fn(async () => "new");
    const onError = vi.fn();
    const onComplete = vi.fn();
    const subscription = createRealtimeClient({
      accessToken: "old",
      baseURL,
      refreshAccessToken,
    }).subscribeToRun("run_1", { onError, onComplete });
    await expect(subscription[Symbol.asyncIterator]().next()).rejects.toMatchObject({
      status: 401,
    });
    expect(attempts).toBe(2);
    expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onComplete).not.toHaveBeenCalled();
    subscription.unsubscribe();
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("surfaces refresh failures without retrying the mint", async () => {
    const baseURL = await serve((_request, response) => response.writeHead(401).end());
    const refreshAccessToken = vi.fn(async () => {
      throw new Error("mint unavailable");
    });
    const subscription = createRealtimeClient({
      accessToken: "old",
      baseURL,
      refreshAccessToken,
    }).subscribeToRun("run_1");
    await expect(subscription[Symbol.asyncIterator]().next()).rejects.toThrow("mint unavailable");
    expect(refreshAccessToken).toHaveBeenCalledTimes(1);
  });

  it("reports callback failures with no unhandled pump rejection", async () => {
    const baseURL = await serve((_request, response) =>
      reply(response, [change(row()), upToDate], "0_0")
    );
    const onError = vi.fn();
    const subscription = client(baseURL).subscribeToRun("run_1", {
      onUpdate: () => {
        throw new Error("render failed");
      },
      onError,
    });
    await expect(subscription[Symbol.asyncIterator]().next()).rejects.toThrow("render failed");
    expect(onError).toHaveBeenCalledTimes(1);
  });
  it("rotates a stale shape on 409 without leaking old partial rows", async () => {
    const baseURL = await serve((_request, response, url) => {
      const handle = url.searchParams.get("handle");
      if (!handle) reply(response, [change(row({ metadata: '{"stale":true}' }))], "0_0", false);
      else if (handle === "shape_1") {
        response.writeHead(409, {
          "content-type": "application/json",
          "electric-handle": "shape_2",
        });
        response.end(JSON.stringify([{ headers: { control: "must-refetch" } }]));
      } else
        reply(
          response,
          [
            change(row({ metadata: '{"progress":100}', completedAt: "2026-01-01T00:01:00Z" })),
            upToDate,
          ],
          "0_1",
          true,
          "shape_2"
        );
    });
    const runs = [];
    for await (const run of client(baseURL).subscribeToRun("run_1")) runs.push(run);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.metadata).toEqual({ progress: 100 });
  });

  it("decodes SuperJSON, text, dates and Electric column types", async () => {
    const baseURL = await serve((_request, response) => {
      response.writeHead(200, {
        "content-type": "application/json",
        "electric-handle": "shape_1",
        "electric-offset": "0_0",
        "electric-schema": JSON.stringify({
          costInCents: { type: "float8" },
          isTest: { type: "bool" },
          runTags: { type: "text", dims: 1 },
        }),
      });
      response.end(
        JSON.stringify([
          change(
            row({
              payload: "hello",
              payloadType: "text/plain",
              output: SuperJSON.stringify({ date: new Date("2026-01-01T00:00:00Z"), count: 2n }),
              outputType: "application/super+json",
              costInCents: "2.5",
              isTest: "t",
              runTags: '{"one","two"}',
              completedAt: "2026-01-01T00:01:00Z",
            })
          ),
          upToDate,
        ])
      );
    });
    for await (const run of client(baseURL).subscribeToRun("run_1")) {
      expect(run.output).toEqual({ date: new Date("2026-01-01T00:00:00Z"), count: 2n });
      expect(run).toMatchObject({
        payload: "hello",
        costInCents: 2.5,
        isTest: true,
        tags: ["one", "two"],
      });
    }
  });

  it.each([false, true])(
    "downloads stored packets without sending credentials to storage (legacy: %s)",
    async (legacy) => {
      const routes: string[] = [];
      let storageAuth: string | undefined;
      const storageURL = await serve((request, response) => {
        storageAuth = request.headers.authorization;
        response
          .writeHead(200, { "content-type": "application/json; charset=utf-8" })
          .end('{"large":true}');
      });
      const baseURL = await serve((_request, response, url) => {
        routes.push(url.pathname);
        if (url.pathname.includes("/realtime/"))
          reply(
            response,
            [
              change(
                row({
                  output: "bucket/path",
                  outputType: "application/store",
                  completedAt: "2026-01-01T00:01:00Z",
                })
              ),
              upToDate,
            ],
            "0_0"
          );
        else if (legacy && url.pathname.includes("/runs/")) response.writeHead(404).end();
        else
          response
            .writeHead(200, { "content-type": "application/json" })
            .end(JSON.stringify({ presignedUrl: storageURL }));
      });
      for await (const run of client(baseURL).subscribeToRun("run_1"))
        expect(run.output).toEqual({ large: true });
      expect(routes).toContain("/api/v1/runs/run_1/packets/output");
      if (legacy) expect(routes).toContain("/api/v1/packets/bucket%2Fpath");
      expect(storageAuth).toBeUndefined();
    }
  );

  it.each([
    { friendlyId: undefined },
    { createdAt: "invalid" },
    { output: "{", outputType: "application/json" },
  ])("rejects malformed rows and packets: %j", async (overrides) => {
    const baseURL = await serve((_request, response) =>
      reply(response, [change(row(overrides)), upToDate], "0_0")
    );
    const onError = vi.fn();
    const subscription = client(baseURL).subscribeToRun("run_1", { onError });
    await expect(subscription[Symbol.asyncIterator]().next()).rejects.toBeInstanceOf(Error);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("keeps concurrent iterator reads ordered", async () => {
    const baseURL = await serve((_request, response, url) => {
      if (url.searchParams.get("offset") === "-1")
        reply(response, [change(row()), upToDate], "0_0");
      else
        reply(
          response,
          [change({ completedAt: "2026-01-01T00:01:00Z" }, "update"), upToDate],
          "0_1"
        );
    });
    const iterator = client(baseURL).subscribeToRun("run_1")[Symbol.asyncIterator]();
    const [first, second, end] = await Promise.all([
      iterator.next(),
      iterator.next(),
      iterator.next(),
    ]);
    expect(first.value.finishedAt).toBeUndefined();
    expect(second.value.finishedAt).toBeInstanceOf(Date);
    expect(end.done).toBe(true);
  });
  it("allows only one auth refresh over the subscription lifetime", async () => {
    let rejected = false;
    const baseURL = await serve((request, response, url) => {
      if (
        request.headers.authorization === "Bearer old" ||
        url.searchParams.get("offset") !== "-1"
      ) {
        rejected = true;
        response.writeHead(401).end();
      } else reply(response, [change(row()), upToDate], "0_0");
    });
    const refreshAccessToken = vi.fn(async () => "new");
    const subscription = createRealtimeClient({
      accessToken: "old",
      baseURL,
      refreshAccessToken,
    }).subscribeToRun("run_1");
    const iterator = subscription[Symbol.asyncIterator]();
    expect((await iterator.next()).value.status).toBe("EXECUTING");
    await expect(iterator.next()).rejects.toMatchObject({ name: "TriggerApiError", status: 401 });
    expect(rejected).toBe(true);
    expect(refreshAccessToken).toHaveBeenCalledTimes(1);
  });

  it("aborts while a shared token mint is pending without reconnecting", async () => {
    let attempts = 0;
    const baseURL = await serve((_request, response) => {
      attempts++;
      response.writeHead(401).end();
    });
    let release!: (token: string) => void;
    const mint = new Promise<string>((resolve) => {
      release = resolve;
    });
    const refreshAccessToken = vi.fn(() => mint);
    const controller = new AbortController();
    const onError = vi.fn();
    const subscription = createRealtimeClient({
      accessToken: "old",
      baseURL,
      refreshAccessToken,
    }).subscribeToRun("run_1", { signal: controller.signal, onError });
    const pending = subscription[Symbol.asyncIterator]().next();
    await vi.waitFor(() => expect(refreshAccessToken).toHaveBeenCalledTimes(1));
    controller.abort();
    expect((await pending).done).toBe(true);
    release("new");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(attempts).toBe(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it("drops deleted rows while catching up and emits no stale snapshot", async () => {
    const baseURL = await serve((_request, response, url) => {
      if (url.searchParams.get("offset") === "-1") reply(response, [change(row())], "0_0", false);
      else
        reply(
          response,
          [
            change({}, "delete"),
            change(
              row({ friendlyId: "run_2", completedAt: "2026-01-01T00:01:00Z" }),
              "insert",
              "second"
            ),
            upToDate,
          ],
          "0_1"
        );
    });
    const ids = [];
    for await (const run of client(baseURL).subscribeToRun("run_1")) ids.push(run.id);
    expect(ids).toEqual(["run_2"]);
  });

  it("decodes core's binary SuperJSON representation without Node globals", async () => {
    const baseURL = await serve((_request, response) =>
      reply(
        response,
        [
          change(
            row({
              output: JSON.stringify({
                json: [1, 2, 255],
                meta: { values: [["custom", "buffer"]], v: 1 },
              }),
              outputType: "application/super+json",
              completedAt: "2026-01-01T00:01:00Z",
            })
          ),
          upToDate,
        ],
        "0_0"
      )
    );
    for await (const run of client(baseURL).subscribeToRun("run_1"))
      expect(run.output).toEqual(new Uint8Array([1, 2, 255]));
  });
});
