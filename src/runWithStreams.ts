import type { AnyTask, TaskRunShape } from "@trigger.dev/core/v3";
import type { RealtimeClient } from "./index.js";
import type { SubscriptionOptions, RealtimeSubscription } from "./subscription.js";
import type { StreamOptions } from "./stream.js";
import { managedSubscription } from "./managedSubscription.js";

/** Mirrors core's internal RunWithStreamsResult without an unexported import. */
export type RunWithStreamsResult<TRun, TStreams extends Record<string, unknown>> =
  | { type: "run"; run: TRun }
  | { [K in keyof TStreams]: { type: K; chunk: TStreams[K]; run: TRun } }[keyof TStreams];

export type RunWithStreamsUpdate<
  TTask extends AnyTask,
  TStreams extends Record<string, unknown>,
> = RunWithStreamsResult<TaskRunShape<TTask>, TStreams> & {
  streams: { [K in keyof TStreams]?: readonly TStreams[K][] };
};

export interface RunWithStreamsOptions<
  TTask extends AnyTask,
  TStreams extends Record<string, unknown>,
> extends Omit<SubscriptionOptions<RunWithStreamsUpdate<TTask, TStreams>>, "onUpdate"> {
  onUpdate?: (value: RunWithStreamsUpdate<TTask, TStreams>) => void | Promise<void>;
  streamOptions?: Pick<StreamOptions<unknown>, "startIndex" | "timeoutInSeconds" | "throttleInMs">;
}

export function subscribeToRunWithStreams<
  TTask extends AnyTask,
  TStreams extends Record<string, unknown>,
>(client: RealtimeClient, runId: string, options: RunWithStreamsOptions<TTask, TStreams>) {
  return managedSubscription(options, async (signal, emit) => {
    const children: RealtimeSubscription<unknown>[] = [];
    const active = new Set<string>();
    const streams: Record<string, readonly unknown[]> = Object.create(null);
    let latest: TaskRunShape<TTask>;
    let runDone = false;
    let pending = 0;
    let serial = Promise.resolve();
    await new Promise<void>((resolve, reject) => {
      const complete = () => {
        if (runDone && pending === 0) void serial.then(resolve, reject);
      };
      const enqueue = (value: RunWithStreamsResult<TaskRunShape<TTask>, TStreams>) => {
        const update = { ...value, streams: { ...streams } } as RunWithStreamsUpdate<
          TTask,
          TStreams
        >;
        serial = serial.then(() => emit(update));
        void serial.catch(reject);
      };
      signal.addEventListener("abort", () => resolve(), { once: true });
      const runSubscription = client.subscribeToRun<TTask>(runId, {
        signal,
        ...(options.skipColumns ? { skipColumns: options.skipColumns } : {}),
        ...(options.stopOnCompletion !== undefined
          ? { stopOnCompletion: options.stopOnCompletion }
          : {}),
        onError: reject,
        onComplete: () => {
          runDone = true;
          complete();
        },
        onUpdate(run) {
          latest = run;
          enqueue({ type: "run", run });
          for (const key of run.realtimeStreams) {
            if (active.has(key)) continue;
            active.add(key);
            pending++;
            children.push(
              client.subscribeToStream<unknown>(runId, key, {
                ...options.streamOptions,
                signal,
                onUpdate(parts) {
                  streams[key] = parts;
                  enqueue({
                    type: key,
                    chunk: parts[parts.length - 1],
                    run: latest,
                  } as RunWithStreamsResult<TaskRunShape<TTask>, TStreams>);
                  return serial;
                },
                onError: reject,
                onComplete: () => {
                  pending--;
                  complete();
                },
              })
            );
          }
          return serial;
        },
      });
      children.push(runSubscription);
    }).finally(() => {
      for (const child of children) child.unsubscribe();
    });
  });
}
