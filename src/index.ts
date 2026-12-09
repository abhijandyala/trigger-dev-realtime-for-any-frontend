import { RealtimeApiError } from "./errors.js";
import {
  subscribe,
  type SubscriptionOptions,
  type TagSubscriptionOptions,
  type RealtimeSubscription,
} from "./subscription.js";
import type { AnyTask, TaskRunShape, RealtimeRunSkipColumns } from "@trigger.dev/core/v3";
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

export interface RealtimeClient {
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
    refreshBudget?: { used: boolean }
  ): Promise<Response> {
    const connect = (token: string) => {
      signal?.throwIfAborted();
      const headers = new Headers({
        Authorization: `Bearer ${token}`,
        "trigger-version": "4.9.0",
        "x-trigger-electric-version": "1.0.0-beta.1",
        "x-trigger-api-version": "2025-07-16",
      });
      if (previewBranch) headers.set("x-trigger-branch", previewBranch);
      return fetch(url, { headers, ...(signal ? { signal } : {}) });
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

  return {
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
}
