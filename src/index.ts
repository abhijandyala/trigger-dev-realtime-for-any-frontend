import type { RealtimeRunSkipColumns } from "@trigger.dev/core/v3";
import {
  refreshAccessTokenOnce,
  waitForAccessToken,
  type RefreshAccessToken,
} from "./refreshAccessToken.js";

export type { RefreshAccessToken } from "./refreshAccessToken.js";
export type { RealtimeRunSkipColumns } from "@trigger.dev/core/v3";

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
  /**
   * Open the raw Electric run feed. The caller owns and must consume or cancel
   * response.body. Parsing, polling and run subscriptions are a separate layer.
   * Retries authentication once on 401/403 when a refresher is configured.
   */
  openRunConnection(runId: string, options?: OpenRunConnectionOptions): Promise<Response>;
}

export class RealtimeApiError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Trigger.dev realtime request failed (${status})`);
    // Matches core's structural auth-error contract without importing its barrel.
    this.name = "TriggerApiError";
    this.status = status;
  }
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

  return {
    async openRunConnection(runId, connectionOptions = {}) {
      if (!runId.trim()) throw new Error("Missing runId");
      const url = new URL(`${base}/realtime/v1/runs/${encodeURIComponent(runId)}`);
      url.search = new URLSearchParams(connectionOptions.query).toString();
      if (connectionOptions.skipColumns) {
        url.searchParams.set("skipColumns", connectionOptions.skipColumns.join(","));
      }

      const connect = (token: string) => {
        connectionOptions.signal?.throwIfAborted();
        const headers = new Headers({
          Authorization: `Bearer ${token}`,
          "trigger-version": "4.9.0",
          "x-trigger-electric-version": "1.0.0-beta.1",
          "x-trigger-api-version": "2025-07-16",
        });
        if (previewBranch) headers.set("x-trigger-branch", previewBranch);
        return fetch(url, {
          headers,
          ...(connectionOptions.signal ? { signal: connectionOptions.signal } : {}),
        });
      };

      const attemptedToken = accessToken;
      let response = await connect(attemptedToken);
      if ((response.status === 401 || response.status === 403) && refreshAccessToken) {
        await response.body?.cancel();
        connectionOptions.signal?.throwIfAborted();
        // A different connection may have refreshed while this request was in flight.
        if (accessToken === attemptedToken) {
          accessToken = validateToken(
            await waitForAccessToken(
              refreshAccessTokenOnce(refreshAccessToken),
              connectionOptions.signal
            )
          );
        }
        response = await connect(accessToken);
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new RealtimeApiError(response.status);
      }
      return response;
    },
  };
}
