export type RefreshAccessToken = () => Promise<string>;

// Same ownership model as core's refreshAccessTokenOnce: clients that share a
// refresher share an in-flight mint, but separate token owners stay isolated.
const pendingRefreshes = new WeakMap<RefreshAccessToken, Promise<string>>();

export function refreshAccessTokenOnce(refresh: RefreshAccessToken): Promise<string> {
  const pending = pendingRefreshes.get(refresh);
  if (pending) return pending;

  // Start on a microtask so synchronous throws also clear the pending entry.
  const promise = Promise.resolve()
    .then(refresh)
    .finally(() => pendingRefreshes.delete(refresh));
  pendingRefreshes.set(refresh, promise);
  return promise;
}

/** Aborting a connection must not cancel a mint shared with other connections. */
export function waitForAccessToken(
  promise: Promise<string>,
  signal?: AbortSignal
): Promise<string> {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}
