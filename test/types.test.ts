import { expectTypeOf, it } from "vitest";
import type { TaskRunShape } from "@trigger.dev/core/v3";
import type { progressTask } from "./fixtures/task.js";
import { createRealtimeClient } from "../src/index.js";

it("preserves task inference across all subscription entry points", () => {
  const client = createRealtimeClient({ accessToken: "public_test" });
  const signal = AbortSignal.abort();
  const run = client.subscribeToRun<typeof progressTask>("run_1", {
    signal,
    onUpdate(value) {
      expectTypeOf(value.payload).toEqualTypeOf<{ name: string }>();
      expectTypeOf(value.output).toEqualTypeOf<{ ok: boolean } | undefined>();
      expectTypeOf(value.metadata).toEqualTypeOf<TaskRunShape<typeof progressTask>["metadata"]>();
      // @ts-expect-error An unrelated output field must not typecheck.
      void value.output?.missing;
    },
  });
  const tag = client.subscribeToRunsWithTag<typeof progressTask>("user:1", { signal });
  const batch = client.subscribeToBatch<typeof progressTask>("batch_1", { signal });
  for (const subscription of [run, tag, batch]) {
    expectTypeOf(subscription).toExtend<AsyncIterable<TaskRunShape<typeof progressTask>>>();
    subscription.unsubscribe();
  }
});
