<script lang="ts">
  import { setTriggerAuth } from "trigger-realtime-browser/svelte";
  import Consumer from "./Consumer.svelte";

  let { id, mode, accessToken, baseURL }: {
    id: string | undefined;
    mode: "run" | "tag" | "stream";
    accessToken: string;
    baseURL: string;
  } = $props();
  setTriggerAuth(() => ({ accessToken, baseURL }));
</script>

<Consumer {id} {mode} />
