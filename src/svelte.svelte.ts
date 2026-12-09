import { getContext, setContext, untrack } from "svelte";
import type { AnyTask, TaskRunShape } from "@trigger.dev/core/v3";
import { createRealtimeClient } from "./index.js";
import type { RealtimeClient, RealtimeClientOptions, RealtimeSubscription } from "./index.js";
import { asError, collectRuns } from "./adapter.js";
import type { RealtimeState, RunOptions, RunsOptions, PartsOptions } from "./adapter.js";
import type { Observer } from "./managedSubscription.js";

export type Source<T> = T | (() => T);
export type TriggerAuth = Source<RealtimeClientOptions>;
const authKey = Symbol("trigger-realtime-browser.auth");
const read = <T>(source: Source<T>): T =>
  typeof source === "function" ? (source as () => T)() : source;

/** Call during a parent component's initialization; use a getter for reactive auth. */
export function setTriggerAuth(auth: TriggerAuth): TriggerAuth {
  return setContext(authKey, auth);
}
export function getTriggerAuth(): TriggerAuth {
  const auth = getContext<TriggerAuth | undefined>(authKey);
  if (!auth) throw new Error("Missing Trigger auth: call setTriggerAuth or pass auth explicitly");
  return auth;
}

function observe<T>(
  initial: () => T,
  connect: (observer: Observer<T>) => RealtimeSubscription<unknown> | undefined
): RealtimeState<T> {
  const state = $state<RealtimeState<T>>({
    data: initial(),
    error: undefined,
    isLoading: false,
    isComplete: false,
  });
  $effect(() => {
    let active = true;
    state.data = initial();
    state.error = undefined;
    state.isLoading = false;
    state.isComplete = false;
    const observer: Observer<T> = {
      onUpdate(data) {
        if (active) {
          state.data = data;
          state.isLoading = false;
        }
      },
      onError(error) {
        if (active) {
          state.error = error;
          state.isLoading = false;
        }
      },
      onComplete() {
        if (active) {
          state.isComplete = true;
          state.isLoading = false;
        }
      },
    };
    let subscription: RealtimeSubscription<unknown> | undefined;
    try {
      subscription = connect(observer);
      state.isLoading = !!subscription;
    } catch (error) {
      observer.onError?.(asError(error));
    }
    return () => {
      active = false;
      subscription?.unsubscribe();
    };
  });
  return state;
}

function client(auth: TriggerAuth): RealtimeClient {
  // Read all configuration inside the effect, including individual reactive token fields.
  return createRealtimeClient({ ...read(auth) });
}

export function createRealtimeRun<TTask extends AnyTask = AnyTask>(
  runId: Source<string | undefined>,
  auth: TriggerAuth = getTriggerAuth(),
  options: RunOptions<TaskRunShape<TTask>> = {}
) {
  return observe<TaskRunShape<TTask> | undefined>(
    () => undefined,
    (observer) => {
      const id = read(runId);
      const api = client(auth);
      return id
        ? untrack(() => api.subscribeToRun<TTask>(id, { ...options, ...observer }))
        : undefined;
    }
  );
}

export function createRealtimeStream<T = unknown>(
  runId: Source<string | undefined>,
  streamKey: Source<string>,
  auth: TriggerAuth = getTriggerAuth(),
  options: PartsOptions<T> = {}
) {
  return observe<readonly T[]>(
    () => [],
    (observer) => {
      const id = read(runId),
        key = read(streamKey);
      const api = client(auth);
      return id
        ? untrack(() => api.subscribeToStream<T>(id, key, { ...options, ...observer }))
        : undefined;
    }
  );
}

export function createRealtimeRunsWithTag<TTask extends AnyTask = AnyTask>(
  tag: Source<string | string[] | undefined>,
  auth: TriggerAuth = getTriggerAuth(),
  options: RunsOptions<TaskRunShape<TTask>> = {}
) {
  return observe<readonly TaskRunShape<TTask>[]>(
    () => [],
    (observer) => {
      const tags = read(tag);
      const api = client(auth);
      const collect = collectRuns<TaskRunShape<TTask>>();
      return tags
        ? untrack(() =>
            api.subscribeToRunsWithTag<TTask>(tags, {
              ...options,
              ...observer,
              onUpdate: (run) => observer.onUpdate?.(collect(run)),
            })
          )
        : undefined;
    }
  );
}
