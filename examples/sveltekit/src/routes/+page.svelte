<script lang="ts">
  import { onMount } from "svelte";
  import { createRealtimeClient } from "trigger-realtime-browser";
  import { createRealtimeRun, createRealtimeStream, createRealtimeRunsWithTag } from "trigger-realtime-browser/svelte";
  import type { progressTask, llmTask } from "../../../trigger/src/trigger/demo.js";

  let accessToken = $state("");
  let tag = $state<string>();
  let progressId = $state<string>();
  let llmId = $state<string>();
  let prompt = $state("Explain durable background tasks in three sentences.");
  let busy = $state(false);
  let error = $state("");
  const controller = new AbortController();
  async function token(kind = "read", taskId?: string) {
    const response = await fetch("/api/token", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, taskId }), signal: controller.signal,
    });
    if (!response.ok) throw new Error(await response.text());
    return response.json() as Promise<{ accessToken: string; tag: string }>;
  }
  const auth = () => ({
    accessToken: accessToken || "pending",
    refreshAccessToken: async () => (await token()).accessToken,
  });
  const progress = createRealtimeRun<typeof progressTask>(() => progressId, auth);
  const llm = createRealtimeRun<typeof llmTask>(() => llmId, auth);
  const text = createRealtimeStream<string>(() => llmId, "text", auth, { startIndex: 0 });
  const runs = createRealtimeRunsWithTag(() => tag, auth, { createdAt: "1h" });
  onMount(() => {
    void token().then((result) => {
      accessToken = result.accessToken;
      tag = result.tag;
    }).catch((cause) => { error = String(cause); });
    return () => controller.abort();
  });
  async function generate() {
    busy = true;
    error = "";
    progressId = undefined;
    llmId = undefined;
    try {
      const progressToken = await token("trigger", "browser-progress");
      const progressHandle = await createRealtimeClient(progressToken).triggerTask<typeof progressTask>(
        "browser-progress", undefined, { tags: [tag!], signal: controller.signal }
      );
      progressId = progressHandle.id;
      const llmToken = await token("trigger", "browser-llm");
      const llmHandle = await createRealtimeClient(llmToken).triggerTask<typeof llmTask>(
        "browser-llm", { prompt }, { tags: [tag!], signal: controller.signal }
      );
      llmId = llmHandle.id;
    } catch (cause) { error = String(cause); }
    finally { busy = false; }
  }
</script>

<svelte:head><title>Trigger.dev Realtime · Svelte 5</title></svelte:head>
<main>
  <p>Trigger.dev Realtime / Svelte 5</p>
  <h1>Background work, live in your browser</h1>
  <p>Start a progress task and an LLM task with scoped public tokens.</p>
  <form onsubmit={(event) => { event.preventDefault(); void generate(); }}>
    <label for="prompt">Prompt</label>
    <textarea id="prompt" bind:value={prompt} maxlength="500" required></textarea>
    <button disabled={!tag || busy}>{busy ? "Starting tasks…" : "Generate"}</button>
  </form>
  <p role="status">{progress.data?.status ?? "No progress run yet"} · {llm.data?.status ?? "No LLM run yet"}</p>
  <label for="progress">Progress: {Number(progress.data?.metadata?.progress ?? 0)}%</label>
  <progress id="progress" max="100" value={Number(progress.data?.metadata?.progress ?? 0)}></progress>
  <h2>Streamed response</h2>
  <pre aria-label="Streamed response">{text.data.join("") || "Tokens will appear here."}</pre>
  {#if error || progress.error || llm.error || text.error || runs.error}
    <p role="alert">{error || progress.error?.message || llm.error?.message || text.error?.message || runs.error?.message}</p>
  {/if}
  <h2>Runs in this session</h2>
  {#each runs.data as run (run.id)}<p><code>{run.id}</code> · {run.status}</p>{:else}<p>No runs yet.</p>{/each}
  <p><a href="/vanilla/index.html" target="_blank" rel="noreferrer">Watch these runs in plain HTML</a></p>
</main>

<style>
  :global(body) { margin: 0; background: #111; color: #eee; font: 16px/1.6 system-ui, sans-serif; }
  main { max-width: 760px; margin: auto; padding: 32px 20px; }
  h1 { font-size: 2rem; line-height: 1.2; }
  textarea, progress { display: block; width: 100%; box-sizing: border-box; }
  textarea { min-height: 90px; padding: 12px; font: inherit; }
  button { margin-top: 12px; padding: 10px 24px; font: inherit; cursor: pointer; }
  button:disabled { cursor: wait; }
  a { color: #8ef0ba; }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; min-height: 100px; padding: 16px; background: #222; }
  [role="alert"] { color: #ffb4b4; }
  :global(:focus-visible) { outline: 3px solid #8ef0ba; outline-offset: 3px; }
</style>
