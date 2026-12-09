import { FetchError, ShapeStream, isChangeMessage, isControlMessage } from "@electric-sql/client";
import type { AnyTask, RealtimeRunSkipColumns, TaskRunShape } from "@trigger.dev/core/v3";
import { RealtimeApiError } from "./errors.js";
import { deserializeRun } from "./deserializeRun.js";

export interface SubscriptionOptions<T> {
  signal?: AbortSignal;
  skipColumns?: RealtimeRunSkipColumns;
  /** Defaults to true for a single run, false for tag and batch feeds. */
  stopOnCompletion?: boolean;
  onUpdate?: (run: T) => void | Promise<void>;
  onError?: (error: Error) => void;
  /** Called once on normal completion, abort, or unsubscribe. Not called on error. */
  onComplete?: () => void;
}

export interface TagSubscriptionOptions<T> extends SubscriptionOptions<T> {
  /** Same relative duration or ISO timestamp filter accepted by Trigger.dev. */
  createdAt?: string;
}

export interface RealtimeSubscription<T> extends AsyncIterable<T> {
  unsubscribe(): void;
}

export type SubscriptionFetch = (url: string, signal: AbortSignal) => Promise<Response>;

/** Electric owns polling, schema parsing, cursors, backoff and 409 shape rotation. */
export function subscribe<TTask extends AnyTask>(
  url: string,
  request: SubscriptionFetch,
  options: SubscriptionOptions<TaskRunShape<TTask>>,
  stopOnCompletion: boolean
): RealtimeSubscription<TaskRunShape<TTask>> {
  type Run = TaskRunShape<TTask>;
  const controller = new AbortController();
  const rows = new Map<string, Record<string, unknown>>();
  const changed = new Set<string>();
  // Allocate no iterator backlog for callback-only subscriptions.
  let queue: Run[] = [];
  let iteratorClaimed = false;
  let closed = false;
  let failure: Error | undefined;
  const waiting = new Set<() => void>();
  const notify = () => {
    for (const wake of waiting) wake();
    waiting.clear();
  };
  let detach: (() => void) | undefined;

  const finish = (error?: Error) => {
    if (closed) return;
    closed = true;
    failure = error;
    if (error) queue = [];
    controller.abort();
    detach?.();
    options.signal?.removeEventListener("abort", onAbort);
    rows.clear();
    changed.clear();
    notify();
    // Callback exceptions must not leave a rejected background promise.
    try {
      if (error) options.onError?.(error);
      else options.onComplete?.();
    } catch {
      // The subscription is already closed. Iterator errors retain the original cause.
    }
  };
  const onAbort = () => {
    queue = [];
    finish();
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  // Deferring start lets a for-await consumer attach before the first update.
  queueMicrotask(() => {
    if (options.signal?.aborted) onAbort();
    if (closed) return;
    try {
      const stream = new ShapeStream({
        url,
        signal: controller.signal,
        // Trigger.dev run feeds use Electric long polling, not stream SSE.
        liveSse: false,
        backoffOptions: { initialDelay: 100, maxDelay: 1000, multiplier: 2, maxRetries: 0 },
        fetchClient: (input, init) => request(String(input), init?.signal ?? controller.signal),
        onError: (error) =>
          finish(error instanceof FetchError ? new RealtimeApiError(error.status) : error),
      });
      detach = stream.subscribe(
        async (messages) => {
          try {
            let upToDate = false;
            for (const message of messages) {
              if (closed) return;
              if (isChangeMessage(message)) {
                if (message.headers.operation === "delete") {
                  rows.delete(message.key);
                  changed.delete(message.key);
                } else {
                  const previous =
                    message.headers.operation === "update" ? rows.get(message.key) : {};
                  rows.set(message.key, { ...previous, ...message.value });
                  changed.add(message.key);
                }
              } else if (isControlMessage(message)) {
                if (message.headers.control === "must-refetch") {
                  rows.clear();
                  changed.clear();
                }
                if (message.headers.control === "up-to-date") upToDate = true;
              }
            }
            if (!upToDate) return;
            for (const key of changed) {
              const row = rows.get(key);
              if (!row || closed) continue;
              const run = await deserializeRun<TTask>(row, request, url, controller.signal);
              if (closed) return;
              await options.onUpdate?.(run);
              if (closed) return;
              if (iteratorClaimed) {
                // A stalled consumer must not grow memory without bound.
                if (queue.length >= 1024)
                  throw new Error("Realtime iterator backlog exceeded 1024 updates");
                queue.push(run);
                notify();
              }
              if ((options.stopOnCompletion ?? stopOnCompletion) && run.finishedAt) {
                finish();
                return;
              }
            }
            changed.clear();
          } catch (error) {
            if (!closed)
              finish(error instanceof Error ? error : new Error("Realtime update failed"));
          }
        },
        (error) => finish(error)
      );
    } catch (error) {
      finish(error instanceof Error ? error : new Error("Unable to subscribe"));
    }
  });

  return {
    unsubscribe: onAbort,
    [Symbol.asyncIterator]() {
      if (iteratorClaimed) throw new Error("A realtime subscription supports one iterator");
      iteratorClaimed = true;
      return {
        async next(): Promise<IteratorResult<Run>> {
          while (!queue.length && !closed) {
            await new Promise<void>((resolve) => {
              waiting.add(resolve);
            });
          }
          if (failure) throw failure;
          const value = queue.shift();
          return value ? { done: false, value } : { done: true, value: undefined };
        },
        async return(): Promise<IteratorResult<Run>> {
          onAbort();
          return { done: true, value: undefined };
        },
      };
    },
  };
}
