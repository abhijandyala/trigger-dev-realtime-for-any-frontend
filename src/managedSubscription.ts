import type { RealtimeSubscription } from "./subscription.js";

export interface Observer<T> {
  signal?: AbortSignal;
  onUpdate?: (value: T) => void | Promise<void>;
  onError?: (error: Error) => void;
  onComplete?: () => void;
}

/** Shared lifecycle for the stream and merged feeds. Starts on a microtask. */
export function managedSubscription<T>(
  options: Observer<T>,
  pump: (
    signal: AbortSignal,
    emit: (value: T) => Promise<void>,
    hasConsumers: () => boolean
  ) => Promise<void>
): RealtimeSubscription<T> {
  const controller = new AbortController();
  let closed = false;
  let failure: Error | undefined;
  let claimed = false;
  let queue: T[] = [];
  const waiting = new Set<() => void>();
  const notify = () => {
    for (const wake of waiting) wake();
    waiting.clear();
  };
  const finish = (error?: Error) => {
    if (closed) return;
    closed = true;
    failure = error;
    if (error) queue = [];
    controller.abort();
    options.signal?.removeEventListener("abort", stop);
    notify();
    try {
      if (error) options.onError?.(error);
      else options.onComplete?.();
    } catch {
      // Terminal notifications cannot reopen the subscription.
    }
  };
  const stop = () => {
    queue = [];
    finish();
  };
  options.signal?.addEventListener("abort", stop, { once: true });
  queueMicrotask(() => {
    if (options.signal?.aborted) stop();
    if (closed) return;
    void pump(
      controller.signal,
      async (value) => {
        if (closed) return;
        await options.onUpdate?.(value);
        if (closed || !claimed) return;
        if (queue.length >= 1024) throw new Error("Realtime iterator backlog exceeded 1024 updates");
        queue.push(value);
        notify();
      },
      () => !closed && (!!options.onUpdate || claimed)
    ).then(
      () => finish(),
      (error: unknown) => {
        if (!closed)
          finish(error instanceof Error ? error : new Error("Realtime subscription failed"));
      }
    );
  });
  return {
    unsubscribe: stop,
    [Symbol.asyncIterator]() {
      if (claimed) throw new Error("A realtime subscription supports one iterator");
      claimed = true;
      return {
        async next(): Promise<IteratorResult<T>> {
          while (!closed && !queue.length)
            await new Promise<void>((resolve) => {
              waiting.add(resolve);
            });
          if (failure) throw failure;
          if (queue.length) return { done: false, value: queue.shift()! };
          return { done: true, value: undefined };
        },
        async return(): Promise<IteratorResult<T>> {
          stop();
          return { done: true, value: undefined };
        },
      };
    },
  };
}
