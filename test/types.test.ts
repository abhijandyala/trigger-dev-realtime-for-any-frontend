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

it("types stream parts, merged updates and trigger payloads from type-only tasks", () => {
  const client = createRealtimeClient({ accessToken: "public_test" });
  const signal = AbortSignal.abort();
  client.subscribeToStream<string>("run_1", "text", {
    signal,
    onPart(part) {
      expectTypeOf(part).toEqualTypeOf<string>();
    },
    onUpdate(parts) {
      expectTypeOf(parts).toEqualTypeOf<readonly string[]>();
    },
  });
  client.subscribeToRunWithStreams<typeof progressTask, { text: string }>("run_1", {
    signal,
    onUpdate(update) {
      expectTypeOf(update.run.payload).toEqualTypeOf<{ name: string }>();
      expectTypeOf(update.streams.text).toEqualTypeOf<readonly string[] | undefined>();
      if (update.type === "text") expectTypeOf(update.chunk).toEqualTypeOf<string>();
    },
  });
  // Compile-only: prevent network activity while checking call-site constraints.
  const checkTrigger = () => {
    void client.triggerTask<typeof progressTask>("progress", { name: "Ada" });
    // @ts-expect-error Payload must match the task.
    void client.triggerTask<typeof progressTask>("progress", { other: true });
    // @ts-expect-error Task identifier must match the task.
    void client.triggerTask<typeof progressTask>("other", { name: "Ada" });
    void client
      .triggerAndSubscribe<typeof progressTask>("progress", { name: "Ada" })
      .then(({ subscription }) => {
        expectTypeOf(subscription).toExtend<AsyncIterable<TaskRunShape<typeof progressTask>>>();
      });
  };
  void checkTrigger;
});
