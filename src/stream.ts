import { EventSourceParserStream } from "eventsource-parser/stream";
import { RealtimeApiError } from "./errors.js";
import { managedSubscription, type Observer } from "./managedSubscription.js";
import { delay, throttle } from "./throttle.js";

export interface StreamOptions<T> extends Observer<readonly T[]> {
  startIndex?: number;
  timeoutInSeconds?: number;
  throttleInMs?: number;
  onPart?: (part: T) => void | Promise<void>;
}

export type StreamRequest = (signal: AbortSignal, headers: Headers) => Promise<Response>;

function parse(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return data;
  }
}

export function subscribeToStream<T>(request: StreamRequest, options: StreamOptions<T>) {
  for (const [key, value] of Object.entries({
    startIndex: options.startIndex,
    timeoutInSeconds: options.timeoutInSeconds,
    throttleInMs: options.throttleInMs,
  })) {
    if (value !== undefined && (!Number.isFinite(value) || value < 0))
      throw new Error(`${key} must be a non-negative finite number`);
  }
  if (options.startIndex !== undefined && !Number.isInteger(options.startIndex))
    throw new Error("startIndex must be an integer");
  return managedSubscription(options, async (signal, emit, hasConsumers) => {
    const parts: T[] = [];
    let cursor = options.startIndex ? String(options.startIndex - 1) : undefined;
    let retries = 0;
    const pace = throttle(options.throttleInMs ?? 0, signal);
    const seen = new Set<string>();
    while (!signal.aborted) {
      const headers = new Headers({ Accept: "text/event-stream" });
      if (cursor !== undefined) headers.set("Last-Event-ID", cursor);
      if (options.timeoutInSeconds !== undefined)
        headers.set("Timeout-Seconds", String(options.timeoutInSeconds));
      let response: Response;
      try {
        response = await request(signal, headers);
      } catch (error) {
        if (signal.aborted || retries++ >= 3) throw error;
        await delay(100 * 2 ** (retries - 1), signal);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new RealtimeApiError(response.status);
      }
      if (!response.body) throw new Error("Missing stream response body");
      const version = response.headers.get("x-stream-version") ?? "v1";
      if (version !== "v1" && version !== "v2") {
        await response.body.cancel();
        throw new Error("Unsupported stream version");
      }
      const reader = response.body
        .pipeThrough(new TextDecoderStream())
        .pipeThrough(new EventSourceParserStream())
        .getReader();
      let dropped = false;
      try {
        while (!signal.aborted) {
          // Retry transport reads only. Parser/application callback errors are terminal.
          let item;
          try {
            item = await reader.read();
          } catch (error) {
            if (signal.aborted || !(error instanceof TypeError) || retries++ >= 3) throw error;
            dropped = true;
            break;
          }
          if (item.done) return; // Clean EOF is the server's completion signal.
          const event = item.value;
          if (event.event === "error") throw new Error("Trigger.dev stream read failed");
          const records: { id?: string; value: unknown; key?: string; skip?: boolean }[] = [];
          if (version === "v1") {
            records.push({
              ...(event.id ? { id: event.id, key: event.id } : {}),
              value: parse(event.data),
            });
          } else if (event.event === "batch") {
            const batch = JSON.parse(event.data) as {
              records: { seq_num: number; body: string; headers?: [string, string][] }[];
            };
            for (const record of batch.records) {
              const body = record.body
                ? (JSON.parse(record.body) as { data: unknown; id?: string })
                : undefined;
              records.push({
                id: String(record.seq_num),
                value: body?.data,
                ...(body?.id ? { key: body.id } : {}),
                skip: record.headers?.[0]?.[0] === "",
              });
            }
          }
          for (const record of records) {
            if (!record.skip && (!record.key || !seen.has(record.key))) {
              await pace();
              await options.onPart?.(record.value as T);
              parts.push(record.value as T);
              // onPart-only readers avoid quadratic snapshot copying. Observers and
              // iterators still receive independent snapshots, never the mutable history.
              if (hasConsumers()) await emit([...parts]);
              if (record.key) {
                seen.add(record.key);
                if (seen.size > 5000) seen.delete(seen.values().next().value!);
              }
            }
            cursor = record.id ?? cursor;
            retries = 0;
          }
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      if (dropped) await delay(100 * 2 ** (retries - 1), signal);
    }
  });
}
