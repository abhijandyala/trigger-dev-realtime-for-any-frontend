import { expect, expectTypeOf, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import {
  createRealtimeRun,
  createRealtimeStream,
  createRealtimeRunsWithTag,
} from "trigger-realtime-browser/svelte";
import { useRealtimeRun } from "trigger-realtime-browser/vue";
import type {
  createRealtimeRun as SvelteRun,
  createRealtimeStream as SvelteStream,
} from "trigger-realtime-browser/svelte";
import type {
  useRealtimeRun as VueRun,
  useTaskTrigger as VueTrigger,
} from "trigger-realtime-browser/vue";
import type { progressTask } from "./fixtures/task.js";

it("does not open subscriptions during server rendering", async () => {
  const fetch = vi.spyOn(globalThis, "fetch");
  try {
    const auth = { accessToken: "public_test" };
    expect(createRealtimeRun("run_1", auth).data).toBeUndefined();
    expect(createRealtimeStream("run_1", "text", auth).data).toEqual([]);
    expect(createRealtimeRunsWithTag("demo", auth).data).toEqual([]);
    const app = defineComponent({
      setup() {
        const state = useRealtimeRun("run_1", auth);
        return () => h("output", String(state.isLoading.value));
      },
    });
    expect(await renderToString(h(app))).toBe("<output>false</output>");
    await Promise.resolve();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});

it("preserves task and stream types at adapter exports", () => {
  type Run = NonNullable<ReturnType<typeof SvelteRun<typeof progressTask>>["data"]>;
  expectTypeOf<Run["output"]>().toEqualTypeOf<{ ok: boolean } | undefined>();
  expectTypeOf<Run["payload"]>().toEqualTypeOf<{ name: string }>();
  type Vue = NonNullable<ReturnType<typeof VueRun<typeof progressTask>>["data"]["value"]>;
  expectTypeOf<Vue>().toEqualTypeOf<Run>();
  expectTypeOf<ReturnType<typeof SvelteStream<string>>["data"]>().toEqualTypeOf<
    readonly string[]
  >();
  type Submit = ReturnType<typeof VueTrigger<typeof progressTask>>["submit"];
  expectTypeOf<Parameters<Submit>[0]>().toEqualTypeOf<{ name: string }>();
});
