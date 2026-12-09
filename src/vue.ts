import { getCurrentScope, onScopeDispose, onMounted, shallowRef, toValue, watchEffect } from "vue";
import type { MaybeRefOrGetter } from "vue";
import type { AnyTask, TaskIdentifier, TaskPayload, TaskRunShape } from "@trigger.dev/core/v3";
import { createRealtimeClient } from "./index.js";
import type {
  BrowserTriggerOptions,
  RealtimeClientOptions,
  RealtimeSubscription,
  TriggerHandle,
} from "./index.js";
import { asError, collectRuns } from "./adapter.js";
import type { RunOptions, RunsOptions, PartsOptions } from "./adapter.js";
import type { Observer } from "./managedSubscription.js";

export type TriggerAuth = MaybeRefOrGetter<RealtimeClientOptions>;
function requireScope() {
  if (!getCurrentScope()) throw new Error("Trigger composables require an active Vue scope");
}
function observe<T>(
  initial: () => T,
  connect: (observer: Observer<T>) => RealtimeSubscription<unknown> | undefined
) {
  requireScope();
  const data = shallowRef<T>(initial()),
    error = shallowRef<Error>();
  const isLoading = shallowRef(false),
    isComplete = shallowRef(false);
  // Network work starts on mount so server rendering never opens subscriptions.
  const mounted = shallowRef(false);
  onMounted(() => {
    mounted.value = true;
  });
  const stop = watchEffect((cleanup) => {
    if (!mounted.value) return;
    let active = true;
    data.value = initial();
    error.value = undefined;
    isLoading.value = false;
    isComplete.value = false;
    const observer: Observer<T> = {
      onUpdate(value) {
        if (active) {
          data.value = value;
          isLoading.value = false;
        }
      },
      onError(value) {
        if (active) {
          error.value = value;
          isLoading.value = false;
        }
      },
      onComplete() {
        if (active) {
          isComplete.value = true;
          isLoading.value = false;
        }
      },
    };
    let subscription: RealtimeSubscription<unknown> | undefined;
    try {
      subscription = connect(observer);
      isLoading.value = !!subscription;
    } catch (cause) {
      observer.onError?.(asError(cause));
    }
    cleanup(() => {
      active = false;
      subscription?.unsubscribe();
    });
  });
  onScopeDispose(stop);
  return { data, error, isLoading, isComplete };
}
export function useRealtimeRun<TTask extends AnyTask = AnyTask>(
  runId: MaybeRefOrGetter<string | undefined>,
  auth: TriggerAuth,
  options: RunOptions<TaskRunShape<TTask>> = {}
) {
  return observe<TaskRunShape<TTask> | undefined>(
    () => undefined,
    (observer) => {
      const id = toValue(runId),
        api = createRealtimeClient({ ...toValue(auth) });
      return id ? api.subscribeToRun<TTask>(id, { ...options, ...observer }) : undefined;
    }
  );
}
export function useRealtimeStream<T = unknown>(
  runId: MaybeRefOrGetter<string | undefined>,
  streamKey: MaybeRefOrGetter<string>,
  auth: TriggerAuth,
  options: PartsOptions<T> = {}
) {
  return observe<readonly T[]>(
    () => [],
    (observer) => {
      const id = toValue(runId),
        key = toValue(streamKey),
        api = createRealtimeClient({ ...toValue(auth) });
      return id ? api.subscribeToStream<T>(id, key, { ...options, ...observer }) : undefined;
    }
  );
}
export function useRealtimeRunsWithTag<TTask extends AnyTask = AnyTask>(
  tag: MaybeRefOrGetter<string | string[] | undefined>,
  auth: TriggerAuth,
  options: RunsOptions<TaskRunShape<TTask>> = {}
) {
  return observe<readonly TaskRunShape<TTask>[]>(
    () => [],
    (observer) => {
      const tags = toValue(tag),
        api = createRealtimeClient({ ...toValue(auth) });
      const collect = collectRuns<TaskRunShape<TTask>>();
      return tags
        ? api.subscribeToRunsWithTag<TTask>(tags, {
            ...options,
            ...observer,
            onUpdate: (run) => observer.onUpdate?.(collect(run)),
          })
        : undefined;
    }
  );
}

export function useTaskTrigger<TTask extends AnyTask = AnyTask>(
  taskId: MaybeRefOrGetter<TaskIdentifier<TTask>>,
  auth: TriggerAuth
) {
  requireScope();
  const handle = shallowRef<TriggerHandle<TTask>>(),
    error = shallowRef<Error>();
  const isLoading = shallowRef(false);
  let disposed = false,
    sequence = 0;
  const pending = new Set<AbortController>();
  onScopeDispose(() => {
    disposed = true;
    for (const controller of pending) controller.abort();
  });
  async function submit(payload: TaskPayload<TTask>, options: BrowserTriggerOptions = {}) {
    if (disposed) throw new Error("Trigger scope is disposed");
    const current = ++sequence,
      controller = new AbortController();
    const abort = () => controller.abort();
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    pending.add(controller);
    isLoading.value = true;
    error.value = undefined;
    handle.value = undefined;
    try {
      const result = await createRealtimeClient(toValue(auth)).triggerTask<TTask>(
        toValue(taskId),
        payload,
        { ...options, signal: controller.signal }
      );
      if (!disposed && sequence === current) handle.value = result;
      return result;
    } catch (cause) {
      if (!disposed && sequence === current) error.value = asError(cause);
      throw cause;
    } finally {
      pending.delete(controller);
      options.signal?.removeEventListener("abort", abort);
      if (!disposed && sequence === current) isLoading.value = false;
    }
  }
  return { submit, handle, error, isLoading };
}
