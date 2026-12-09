/** Abortable pacing, also used for stream reconnect backoff. No detached timers. */
export function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Serialize notifications and pace them without dropping a final batch. */
export function throttle(milliseconds: number, signal: AbortSignal) {
  let lastFlush = 0;
  return async () => {
    const remaining = lastFlush + milliseconds - Date.now();
    if (remaining > 0) await delay(remaining, signal);
    signal.throwIfAborted();
    lastFlush = Date.now();
  };
}
