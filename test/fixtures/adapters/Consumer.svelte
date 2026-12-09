<script lang="ts">
  import { untrack } from "svelte";
  import {
    createRealtimeRun,
    createRealtimeStream,
    createRealtimeRunsWithTag,
  } from "trigger-realtime-browser/svelte";

  let { id, mode }: { id: string | undefined; mode: "run" | "tag" | "stream" } = $props();
  const selectedMode = untrack(() => mode);
  const state = selectedMode === "run"
    ? createRealtimeRun(() => id)
    : selectedMode === "tag"
      ? createRealtimeRunsWithTag(() => id, undefined, { createdAt: "1h" })
      : createRealtimeStream<string>(() => id, "text", undefined, { startIndex: 0 });
</script>

<output>{JSON.stringify(state)}</output>
