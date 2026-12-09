import SuperJSON from "superjson";
import { subscribeToStream, type StreamOptions } from "./stream.js";
import {
  subscribeToRunWithStreams,
  type RunWithStreamsOptions,
  type RunWithStreamsUpdate,
} from "./runWithStreams.js";
import { RealtimeApiError } from "./errors.js";
import {
  subscribe,
  type SubscriptionOptions,
  type TagSubscriptionOptions,
  type RealtimeSubscription,
} from "./subscription.js";
import type {
  AnyTask,
  TaskRunShape,
  RealtimeRunSkipColumns,
  TaskIdentifier,
  TaskPayload,
  TriggerOptions,
} from "@trigger.dev/core/v3";
import {
  refreshAccessTokenOnce,
  waitForAccessToken,
  type RefreshAccessToken,
} from "./refreshAccessToken.js";

export { RealtimeApiError } from "./errors.js";
export type { RefreshAccessToken } from "./refreshAccessToken.js";
export type {
  SubscriptionOptions,
  TagSubscriptionOptions,
  RealtimeSubscription,
} from "./subscription.js";
export type { TaskRunShape, RealtimeRunSkipColumns } from "@trigger.dev/core/v3";

// Mirror @trigger.dev/core 4.9.0. Update these when the core peer floor moves.
const TRIGGER_VERSION = "4.9.0";
const ELECTRIC_VERSION = "1.0.0-beta.1";
const API_VERSION = "2025-07-16";

export interface RealtimeClientOptions {
  /** A scoped public token minted by your server, never a secret API key. */
  accessToken: string;
  /** Defaults to https://api.trigger.dev. */
  baseURL?: string;
  previewBranch?: string;
  /** Fetch a replacement public token from your server. Concurrent calls deduplicate. */
  refreshAccessToken?: RefreshAccessToken;
}

export interface OpenRunConnectionOptions {
  signal?: AbortSignal;
  skipColumns?: RealtimeRunSkipColumns;
  /** Electric connection parameters, e.g. offset, handle and live. */
  query?: URLSearchParams;
}

export type { StreamOptions } from "./stream.js";
export type {
  RunWithStreamsOptions,
  RunWithStreamsUpdate,
  RunWithStreamsResult,
} from "./runWithStreams.js";

/**
 * Browser subset of trigger options. String idempotency keys are SHA-256 hashed
 * like core outside a task; 64-character keys are treated as already hashed.
 * Hashing requires Web Crypto in a secure context (HTTPS or localhost).
 */
export type BrowserTriggerOptions = Pick<
  TriggerOptions,
  "delay" | "ttl" | "tags" | "maxAttempts" | "metadata" | "maxDuration" | "version" | "queue"
> & { idempotencyKey?: string; signal?: AbortSignal };

export interface TriggerHandle<TTask extends AnyTask> {
  id: string;
  publicAccessToken?: string;
  taskIdentifier: TaskIdentifier<TTask>;
}

export interface RealtimeClient {
  subscribeToStream<T = unknown>(
    runId: string,
    streamKey: string,
    options?: StreamOptions<T>
  ): RealtimeSubscription<readonly T[]>;
  subscribeToRunWithStreams<
    TTask extends AnyTask = AnyTask,
    TStreams extends Record<string, unknown> = Record<string, unknown>,
  >(
    runId: string,
    options?: RunWithStreamsOptions<TTask, TStreams>
  ): RealtimeSubscription<RunWithStreamsUpdate<TTask, TStreams>>;
  triggerTask<TTask extends AnyTask = AnyTask>(
    taskId: TaskIdentifier<TTask>,
    payload: TaskPayload<TTask>,
    options?: BrowserTriggerOptions
  ): Promise<TriggerHandle<TTask>>;
  triggerAndSubscribe<TTask extends AnyTask = AnyTask>(
    taskId: TaskIdentifier<TTask>,
    payload: TaskPayload<TTask>,
    options?: BrowserTriggerOptions,
    subscriptionOptions?: SubscriptionOptions<TaskRunShape<TTask>>
  ): Promise<{
    handle: TriggerHandle<TTask>;
    subscription: RealtimeSubscription<TaskRunShape<TTask>>;
  }>;

  subscribeToRun<TTask extends AnyTask = AnyTask>(
    runId: string,
    options?: SubscriptionOptions<TaskRunShape<TTask>>
  ): RealtimeSubscription<TaskRunShape<TTask>>;
  subscribeToRunsWithTag<TTask extends AnyTask = AnyTask>(
    tag: string | string[],
    options?: TagSubscriptionOptions<TaskRunShape<TTask>>
  ): RealtimeSubscription<TaskRunShape<TTask>>;
  subscribeToBatch<TTask extends AnyTask = AnyTask>(
    batchId: string,
    options?: SubscriptionOptions<TaskRunShape<TTask>>
  ): RealtimeSubscription<TaskRunShape<TTask>>;
  /**
   * Open the raw Electric run feed. The caller owns and must consume or cancel
   * response.body. For parsed, managed updates use subscribeToRun instead.
   * Retries authentication once on 401/403 when a refresher is configured.
   */
  openRunConnection(runId: string, options?: OpenRunConnectionOptions): Promise<Response>;
}

function validateToken(token: string): string {
  if (!token || !token.trim())
    throw new Error("Missing accessToken in createRealtimeClient options");
  // Headers validates values without echoing a token in our error message.
  try {
    new Headers({ Authorization: `Bearer ${token}` });
  } catch {
    throw new Error("Invalid accessToken");
  }
  return token;
}

/** Browser transport fallback. See DESIGN.md for the core import audit. */
export function createRealtimeClient(options: RealtimeClientOptions): RealtimeClient {
  let accessToken = validateToken(options.accessToken);
  const baseURL = new URL(options.baseURL ?? "https://api.trigger.dev");
  if (!["https:", "http:"].includes(baseURL.protocol) || baseURL.username || baseURL.password) {
    throw new Error("baseURL must be an HTTP(S) URL without credentials");
  }
  if (baseURL.search || baseURL.hash) throw new Error("baseURL cannot contain a query or fragment");
  const base = baseURL.href.replace(/\/+$/, "");
  const { previewBranch, refreshAccessToken } = options;

  async function request(
    url: string | URL,
    signal?: AbortSignal,
    refreshBudget?: { used: boolean },
    init: RequestInit = {}
  ): Promise<Response> {
    const connect = (token: string) => {
      signal?.throwIfAborted();
      const headers = new Headers({
        ...Object.fromEntries(new Headers(init.headers)),
        Authorization: `Bearer ${token}`,
        "trigger-version": TRIGGER_VERSION,
        "x-trigger-electric-version": ELECTRIC_VERSION,
        "x-trigger-api-version": API_VERSION,
      });
      if (previewBranch) headers.set("x-trigger-branch", previewBranch);
      return fetch(url, { ...init, headers, ...(signal ? { signal } : {}) });
    };
    const attemptedToken = accessToken;
    let response = await connect(attemptedToken);
    if (
      (response.status === 401 || response.status === 403) &&
      refreshAccessToken &&
      !refreshBudget?.used
    ) {
      if (refreshBudget) refreshBudget.used = true;
      await response.body?.cancel();
      signal?.throwIfAborted();
      if (accessToken === attemptedToken) {
        accessToken = validateToken(
          await waitForAccessToken(refreshAccessTokenOnce(refreshAccessToken), signal)
        );
      }
      response = await connect(accessToken);
    }
    return response;
  }

  function subscription<TTask extends AnyTask>(
    path: string,
    subscriptionOptions: TagSubscriptionOptions<TaskRunShape<TTask>>,
    stopOnCompletion: boolean,
    query = new URLSearchParams()
  ) {
    const url = new URL(`${base}/realtime/v1/${path}`);
    if (subscriptionOptions.skipColumns)
      query.set("skipColumns", subscriptionOptions.skipColumns.join(","));
    url.search = query.toString();
    // One refresh per subscription, including subsequent live polls.
    const refreshBudget = { used: false };
    return subscribe<TTask>(
      url.href,
      (input, signal) => request(input, signal, refreshBudget),
      subscriptionOptions,
      stopOnCompletion
    );
  }

  function identifier(value: string, kind: string): string {
    if (!value.trim()) throw new Error(`Missing ${kind}`);
    return encodeURIComponent(value);
  }

  const client: RealtimeClient = {
    subscribeToStream: (runId, streamKey, streamOptions = {}) => {
      const url = `${base}/realtime/v1/streams/${identifier(runId, "runId")}/${identifier(streamKey, "streamKey")}`;
      const budget = { used: false };
      return subscribeToStream(
        (signal, headers) => request(url, signal, budget, { headers }),
        streamOptions
      );
    },
    subscribeToRunWithStreams: (runId, streamOptions = {}) =>
      subscribeToRunWithStreams(client, runId, streamOptions),
    async triggerTask(taskId, payload, triggerOptions = {}) {
      const { signal, queue, version, idempotencyKey, ...rest } = triggerOptions;
      // Match makeIdempotencyKey, including its prehashed-key and empty-key rules.
      let key = idempotencyKey || undefined;
      if (key && key.length !== 64) {
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
        key = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
      }
      const packet =
        payload === undefined
          ? { payloadType: "application/json" }
          : typeof payload === "string"
            ? { payload, payloadType: "text/plain" }
            : { payload: SuperJSON.stringify(payload), payloadType: "application/super+json" };
      // Never retry a POST after a network failure: the task may already have started.
      const response = await request(
        `${base}/api/v1/tasks/${identifier(taskId, "taskId")}/trigger`,
        signal,
        { used: false },
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            payload: packet.payload,
            options: {
              ...rest,
              ...(key ? { idempotencyKey: key } : {}),
              payloadType: packet.payloadType,
              ...(queue ? { queue: { name: queue } } : {}),
              ...(version ? { lockToVersion: version } : {}),
            },
          }),
        }
      );
      if (!response.ok) {
        await response.body?.cancel();
        throw new RealtimeApiError(response.status);
      }
      const data = (await response.json()) as { id?: unknown };
      if (typeof data.id !== "string" || !data.id.trim())
        throw new Error("Invalid trigger response");
      const token = response.headers.get("x-trigger-jwt");
      return {
        id: data.id,
        taskIdentifier: taskId,
        ...(token ? { publicAccessToken: token } : {}),
      };
    },
    async triggerAndSubscribe(taskId, payload, triggerOptions = {}, subscriptionOptions = {}) {
      const handle = await client.triggerTask(taskId, payload, triggerOptions);
      if (!handle.publicAccessToken)
        throw new Error("Trigger response did not include a run read token");
      const reader = createRealtimeClient({
        accessToken: handle.publicAccessToken,
        baseURL: base,
        ...(previewBranch ? { previewBranch } : {}),
      });
      return {
        handle,
        subscription: reader.subscribeToRun(handle.id, {
          ...(triggerOptions.signal ? { signal: triggerOptions.signal } : {}),
          ...subscriptionOptions,
        }),
      };
    },
    subscribeToRun: (runId, subscriptionOptions = {}) =>
      subscription(`runs/${identifier(runId, "runId")}`, subscriptionOptions, true),
    subscribeToRunsWithTag: (tag, subscriptionOptions = {}) => {
      const tags = Array.isArray(tag) ? tag : [tag];
      if (!tags.length || tags.some((value) => !value.trim())) throw new Error("Missing tag");
      const query = new URLSearchParams({ tags: tags.join(",") });
      if (subscriptionOptions.createdAt) query.set("createdAt", subscriptionOptions.createdAt);
      return subscription("runs", subscriptionOptions, false, query);
    },
    subscribeToBatch: (batchId, subscriptionOptions = {}) =>
      subscription(`batches/${identifier(batchId, "batchId")}`, subscriptionOptions, false),
    async openRunConnection(runId, connectionOptions = {}) {
      const url = new URL(`${base}/realtime/v1/runs/${identifier(runId, "runId")}`);
      url.search = new URLSearchParams(connectionOptions.query).toString();
      if (connectionOptions.skipColumns)
        url.searchParams.set("skipColumns", connectionOptions.skipColumns.join(","));
      const response = await request(url, connectionOptions.signal);
      if (!response.ok) {
        await response.body?.cancel();
        throw new RealtimeApiError(response.status);
      }
      return response;
    },
  };
  return client;
}
