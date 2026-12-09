import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRealtimeClient } from "../src/index.js";
import { throttle } from "../src/throttle.js";
import { makeIdempotencyKey } from "@trigger.dev/core/v3";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});
async function serve(handler: (request: IncomingMessage, response: ServerResponse) => void) {
  const server = createServer(handler);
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
function event(response: ServerResponse, id: string, value: unknown) {
  response.write(`id: ${id}\ndata: ${JSON.stringify(value)}\n\n`);
}
function shape(response: ServerResponse) {
  response.writeHead(200, {
    "content-type": "application/json",
    "electric-handle": "shape_1",
    "electric-offset": "1_0",
    "electric-schema": "{}",
    "electric-up-to-date": "true",
  });
  response.end(
    JSON.stringify([
      {
        key: "run",
        headers: { operation: "insert" },
        value: {
          friendlyId: "run_1",
          taskIdentifier: "progress",
          status: "COMPLETED_SUCCESSFULLY",
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:01Z",
          completedAt: "2026-01-01T00:00:01Z",
          realtimeStreams: ["text"],
        },
      },
      { headers: { control: "up-to-date" } },
    ])
  );
}

describe("stream SSE", () => {
  it("delivers onPart-only streams without an iterator backlog", async () => {
    const baseURL = await serve((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      for (let i = 0; i < 2048; i++) event(response, String(i), i);
      response.end();
    });
    const parts: number[] = [];
    await new Promise<void>((resolve, reject) => {
      createRealtimeClient({ accessToken: "public", baseURL }).subscribeToStream<number>(
        "run_1",
        "text",
        {
          throttleInMs: 0,
          onPart: (part) => {
            parts.push(part);
          },
          onComplete: resolve,
          onError: reject,
        }
      );
    });
    expect(parts).toEqual(Array.from({ length: 2048 }, (_, i) => i));
  });

  it("keeps callback snapshots independent as history grows", async () => {
    const baseURL = await serve((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      event(response, "0", "first");
      event(response, "1", "second");
      response.end();
    });
    const snapshots: (readonly string[])[] = [];
    await new Promise<void>((resolve, reject) => {
      createRealtimeClient({ accessToken: "public", baseURL }).subscribeToStream<string>(
        "run_1",
        "text",
        {
          onUpdate: (parts) => {
            snapshots.push(parts);
          },
          onComplete: resolve,
          onError: reject,
        }
      );
    });
    expect(snapshots).toEqual([["first"], ["first", "second"]]);
    expect(snapshots[0]).not.toBe(snapshots[1]);
  });

  it.each(["v1", "v2"])(
    "replays existing %s parts and resumes after a forced socket drop",
    async (version) => {
      const cursors: (string | undefined)[] = [];
      const tokens: (string | undefined)[] = [];
      let firstResponse: ServerResponse;
      const send = (response: ServerResponse, id: number, text: string) => {
        if (version === "v1") event(response, String(id), text);
        else
          response.write(
            `event: batch\ndata: ${JSON.stringify({
              records: [
                {
                  seq_num: id,
                  timestamp: 123,
                  body: JSON.stringify({ id: `record_${id}`, data: text }),
                },
              ],
            })}\n\n`
          );
      };
      const baseURL = await serve((request, response) => {
        expect(request.url).toBe("/realtime/v1/streams/run_1/text");
        expect(request.headers.accept).toBe("text/event-stream");
        expect(request.headers["timeout-seconds"]).toBe("30");
        cursors.push(request.headers["last-event-id"] as string | undefined);
        tokens.push(request.headers.authorization);
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "x-stream-version": version,
        });
        if (cursors.length === 1) {
          firstResponse = response;
          send(response, 0, "before connect");
        } else {
          send(response, 0, "before connect"); // Overlapping replay must be deduplicated.
          send(response, 1, "after reconnect");
          response.end();
        }
      });
      const onComplete = vi.fn();
      const parts: string[] = [];
      const subscription = createRealtimeClient({
        accessToken: "public",
        baseURL,
      }).subscribeToStream<string>("run_1",
        "text",
        {
        timeoutInSeconds: 30,
        onComplete,
        onPart(part) {
          parts.push(part);
          if (parts.length === 1) firstResponse.destroy();
        },
      });
      const snapshots = [];
      for await (const snapshot of subscription) snapshots.push(snapshot);
      expect(parts).toEqual(["before connect", "after reconnect"]);
      expect(snapshots).toEqual([["before connect"], ["before connect", "after reconnect"]]);
      expect(cursors).toEqual([undefined, "0"]);
      expect(tokens).toEqual(["Bearer public", "Bearer public"]);
      subscription.unsubscribe();
      subscription.unsubscribe();
      expect(onComplete).toHaveBeenCalledTimes(1);
    }
  );

  it("sends startIndex and refreshes once at the same cursor", async () => {
    const requests: IncomingMessage[] = [];
    const baseURL = await serve((request, response) => {
      requests.push(request);
      if (request.headers.authorization === "Bearer expired") {
        response.writeHead(401).end();
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      event(response, "8", { value: 8 });
      response.end();
    });
    const refresh = vi.fn(async () => "fresh");
    const subscription = createRealtimeClient({
      accessToken: "expired",
      baseURL,
      refreshAccessToken: refresh,
    }).subscribeToStream("run_1", "key", { startIndex: 8 });
    const snapshots = [];
    for await (const snapshot of subscription) snapshots.push(snapshot);
    expect(snapshots).toEqual([[{ value: 8 }]]);
    expect(requests.map((request) => request.headers["last-event-id"])).toEqual(["7", "7"]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("aborts a live reader and closes callbacks and iterator once", async () => {
    let connected!: () => void;
    const started = new Promise<void>((resolve) => {
      connected = resolve;
    });
    const baseURL = await serve((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.flushHeaders();
      connected();
    });
    const controller = new AbortController();
    const onComplete = vi.fn();
    const onError = vi.fn();
    const subscription = createRealtimeClient({ accessToken: "token", baseURL }).subscribeToStream(
      "run_1",
      "text",
      { signal: controller.signal, onComplete, onError }
    );
    const next = subscription[Symbol.asyncIterator]().next();
    await started;
    controller.abort();
    expect(await next).toEqual({ done: true, value: undefined });
    subscription.unsubscribe();
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it("makes no request for an already aborted stream", async () => {
    let requests = 0;
    const baseURL = await serve((_request, response) => {
      requests++;
      response.end();
    });
    const subscription = createRealtimeClient({ accessToken: "token", baseURL }).subscribeToStream(
      "run_1",
      "text",
      { signal: AbortSignal.abort() }
    );
    expect(await subscription[Symbol.asyncIterator]().next()).toMatchObject({ done: true });
    expect(requests).toBe(0);
  });

  it.each([403, 404, 500])("treats HTTP %s as terminal", async (status) => {
    let requests = 0;
    const baseURL = await serve((_request, response) => {
      requests++;
      response.writeHead(status).end();
    });
    const onError = vi.fn();
    const onComplete = vi.fn();
    const subscription = createRealtimeClient({ accessToken: "token", baseURL }).subscribeToStream(
      "run_1",
      "text",
      { onError, onComplete }
    );
    await expect(subscription[Symbol.asyncIterator]().next()).rejects.toMatchObject({ status });
    expect(requests).toBe(1);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("does not reconnect when an application callback throws", async () => {
    let requests = 0;
    const baseURL = await serve((_request, response) => {
      requests++;
      response.writeHead(200, { "content-type": "text/event-stream" });
      event(response, "0", "part");
      response.end();
    });
    const subscription = createRealtimeClient({ accessToken: "token", baseURL }).subscribeToStream(
      "run_1",
      "text",
      {
        onPart() {
          throw new TypeError("callback failed");
        },
      }
    );
    await expect(subscription[Symbol.asyncIterator]().next()).rejects.toThrow("callback failed");
    expect(requests).toBe(1);
  });

  it("paces notifications and cancels an outstanding throttle wait", async () => {
    const controller = new AbortController();
    const pace = throttle(10000, controller.signal);
    await pace();
    const waiting = pace();
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
  });

  it("drains discovered historical streams after the final run update", async () => {
    const baseURL = await serve((request, response) => {
      if (request.url?.includes("/streams/")) {
        response.writeHead(200, { "content-type": "text/event-stream" });
        event(response, "0", "hello");
        event(response, "1", " world");
        response.end();
      } else shape(response);
    });
    const subscription = createRealtimeClient({
      accessToken: "token",
      baseURL,
    }).subscribeToRunWithStreams("run_1");
    const updates = [];
    for await (const update of subscription) updates.push(update);
    expect(updates.map((update) => update.type)).toEqual(["run", "text", "text"]);
    expect(updates.at(-1)?.streams).toEqual({ text: ["hello", " world"] });
    expect(updates[0]?.streams).toEqual({});
  });
});

describe("public trigger tokens", () => {
  it("posts serialized payload and uses the returned run token to subscribe", async () => {
    let body: unknown;
    const authorizations: (string | undefined)[] = [];
    const baseURL = await serve((request, response) => {
      authorizations.push(request.headers.authorization);
      expect(request.headers["x-trigger-branch"]).toBe("preview");
      if (request.method === "POST") {
        expect(request.url).toBe("/api/v1/tasks/progress/trigger");
        expect(request.headers["content-type"]).toBe("application/json");
        let text = "";
        request.on("data", (chunk) => {
          text += chunk;
        });
        request.on("end", () => {
          body = JSON.parse(text);
          response.writeHead(200, {
            "content-type": "application/json",
            "x-trigger-jwt": "read_run_1",
          });
          response.end('{"id":"run_1"}');
        });
      } else shape(response);
    });
    const client = createRealtimeClient({
      accessToken: "trigger_progress",
      baseURL,
      previewBranch: "preview",
    });
    const { handle, subscription } = await client.triggerAndSubscribe(
      "progress",
      { name: "Ada" },
      {
        idempotencyKey: "submission_1",
        queue: "browser",
        tags: ["user:1"],
        version: "v1",
      }
    );
    const updates = [];
    for await (const update of subscription) updates.push(update);
    expect(handle).toEqual({
      id: "run_1",
      taskIdentifier: "progress",
      publicAccessToken: "read_run_1",
    });
    expect(authorizations).toEqual(["Bearer trigger_progress", "Bearer read_run_1"]);
    expect(body).toEqual({
      payload: '{"json":{"name":"Ada"}}',
      options: {
        payloadType: "application/super+json",
        idempotencyKey: await makeIdempotencyKey("submission_1"),
        queue: { name: "browser" },
        tags: ["user:1"],
        lockToVersion: "v1",
      },
    });
    expect(updates).toHaveLength(1);
  });

  it.each(["submission_1", "café/你好", "a".repeat(64), "", undefined])(
    "normalizes idempotency key %s like core outside a task",
    async (key) => {
      let sent: { options: { idempotencyKey?: string } } | undefined;
      const baseURL = await serve((request, response) => {
        let text = "";
        request.on("data", (chunk) => {
          text += chunk;
        });
        request.on("end", () => {
          sent = JSON.parse(text);
          response.end('{"id":"run_1"}');
        });
      });
      const client = createRealtimeClient({ accessToken: "trigger", baseURL });
      await client.triggerTask("progress", {}, key === undefined ? {} : { idempotencyKey: key });
      expect(sent!.options.idempotencyKey).toBe(await makeIdempotencyKey(key));
    }
  );

  it("returns a run id without requiring a read token for trigger-only use", async () => {
    const baseURL = await serve((_request, response) => {
      response.end('{"id":"run_1"}');
    });
    const client = createRealtimeClient({ accessToken: "trigger", baseURL });
    expect(await client.triggerTask("progress", "hello")).toEqual({
      id: "run_1",
      taskIdentifier: "progress",
    });
    await expect(client.triggerAndSubscribe("progress", {})).rejects.toThrow("run read token");
  });

  it("does not retry a potentially accepted POST on a network failure", async () => {
    let requests = 0;
    const baseURL = await serve((request) => {
      requests++;
      request.socket.destroy();
    });
    const client = createRealtimeClient({ accessToken: "trigger", baseURL });
    await expect(client.triggerTask("progress", {})).rejects.toThrow();
    expect(requests).toBe(1);
  });

  it("rejects invalid responses and HTTP errors without exposing the body", async () => {
    let status = 200;
    const baseURL = await serve((_request, response) => {
      response.writeHead(status).end('{"secret":"hidden"}');
    });
    const client = createRealtimeClient({ accessToken: "trigger", baseURL });
    await expect(client.triggerTask("progress", {})).rejects.toThrow("Invalid trigger response");
    status = 403;
    await expect(client.triggerTask("progress", {})).rejects.toMatchObject({ status: 403 });
  });
});

it("bounds consecutive stream network retries", async () => {
  let attempts = 0;
  const baseURL = await serve((request) => {
    attempts++;
    request.socket.destroy();
  });
  const subscription = createRealtimeClient({ accessToken: "public", baseURL }).subscribeToStream(
    "run_1",
    "text"
  );
  await expect(subscription[Symbol.asyncIterator]().next()).rejects.toThrow();
  expect(attempts).toBe(4);
});

it("cancels a merged feed's active stream on unsubscribe", async () => {
  let connected!: () => void;
  let closed!: () => void;
  const started = new Promise<void>((resolve) => {
    connected = resolve;
  });
  const stopped = new Promise<void>((resolve) => {
    closed = resolve;
  });
  const baseURL = await serve((request, response) => {
    if (request.url?.includes("/streams/")) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.flushHeaders();
      response.on("close", closed);
      connected();
    } else shape(response);
  });
  const onComplete = vi.fn();
  const subscription = createRealtimeClient({
    accessToken: "public",
    baseURL,
  }).subscribeToRunWithStreams("run_1", { onComplete });
  const iterator = subscription[Symbol.asyncIterator]();
  expect((await iterator.next()).done).toBe(false);
  await started;
  const pending = iterator.next();
  subscription.unsubscribe();
  subscription.unsubscribe();
  expect((await pending).done).toBe(true);
  await stopped;
  expect(onComplete).toHaveBeenCalledTimes(1);
});

it("propagates a child stream error through the merged feed", async () => {
  const baseURL = await serve((request, response) => {
    if (request.url?.includes("/streams/")) response.writeHead(404).end();
    else shape(response);
  });
  const onError = vi.fn();
  const onComplete = vi.fn();
  const subscription = createRealtimeClient({
    accessToken: "public",
    baseURL,
  }).subscribeToRunWithStreams("run_1", { onError, onComplete });
  const iterator = subscription[Symbol.asyncIterator]();
  await iterator.next();
  await expect(iterator.next()).rejects.toMatchObject({ status: 404 });
  expect(onError).toHaveBeenCalledTimes(1);
  expect(onComplete).not.toHaveBeenCalled();
});

it("parses split UTF-8, CRLF and multiline SSE data", async () => {
  const baseURL = await serve((_request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    const bytes = new TextEncoder().encode('id: 0\r\ndata: {"text":\r\ndata: "世界"}\r\n\r\n');
    for (const byte of bytes) response.write(new Uint8Array([byte]));
    response.end();
  });
  const subscription = createRealtimeClient({ accessToken: "public", baseURL }).subscribeToStream(
    "run_1",
    "text"
  );
  const snapshots = [];
  for await (const snapshot of subscription) snapshots.push(snapshot);
  expect(snapshots).toEqual([[{ text: "世界" }]]);
});
