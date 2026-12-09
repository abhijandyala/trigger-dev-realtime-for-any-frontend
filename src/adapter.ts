import type { StreamOptions, SubscriptionOptions, TagSubscriptionOptions } from "./index.js";

/** Reactive adapters own notifications; transport options pass through to core. */
export type RunOptions<T> = Omit<SubscriptionOptions<T>, "onUpdate" | "onError" | "onComplete">;
export type RunsOptions<T> = Omit<TagSubscriptionOptions<T>, "onUpdate" | "onError" | "onComplete">;
export type PartsOptions<T> = Omit<StreamOptions<T>, "onUpdate" | "onError" | "onComplete">;
export interface RealtimeState<T> {
  data: T;
  error: Error | undefined;
  isLoading: boolean;
  isComplete: boolean;
}

/** Preserve first-seen order and replace repeated run IDs without duplicates. */
export function collectRuns<T extends { id: string }>() {
  const runs = new Map<string, T>();
  return (run: T): readonly T[] => {
    runs.set(run.id, run);
    return [...runs.values()];
  };
}

export function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error("Realtime adapter failed");
}
