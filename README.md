# trigger-realtime-browser

A framework-agnostic browser client for Trigger.dev Realtime. ESM only, with
TypeScript declarations and no Node polyfills.
This is an independent package, outside the `@trigger.dev` scope.

[Trigger.dev #1507](https://github.com/triggerdotdev/trigger.dev/issues/1507)
asks for realtime outside React.
[#4711](https://github.com/triggerdotdev/trigger.dev/issues/4711) describes a
SvelteKit browser build failure. This project starts with a transport that can
pass a strict browser bundle check.

**Milestones 1 through 4 of 5:** browser-safe transport, token refresh, run/tag/batch
subscriptions, resumable streams, public-token task triggering, core import audit,
Svelte 5 and Vue adapters, and CI. Full example apps and size budgets remain
for milestone 5.

## Setup

Use Node.js 22+ for development. The runtime needs browser `fetch`, `Headers`,
`URL`, `ReadableStream` and `AbortSignal` APIs.

```sh
npm ci
npm run build
npm run typecheck
npm run lint
npm test
npm run check:browser
```

The package is not published yet. To try it in another app, run `npm pack`, then
install the resulting tarball alongside `@trigger.dev/core@^4.9` in that app.
The core peer supplies types only; it contributes no JavaScript to the bundle.

## Usage

Mint a scoped public token on your server with `auth.createPublicToken` from
`@trigger.dev/sdk`, granting read access only to the run the user may view.
Return it from an authenticated endpoint such as `/api/trigger-token`.
Keep secret API keys on your server. When refreshing, return another token
with the same intended permissions.

```ts
import { createRealtimeClient } from "trigger-realtime-browser";

async function getToken(): Promise<string> {
  const response = await fetch("/api/trigger-token", { method: "POST" });
  if (!response.ok) throw new Error("Unable to obtain a public token");
  const { accessToken } = await response.json();
  return accessToken;
}

const client = createRealtimeClient({
  accessToken: await getToken(),
  // baseURL: "https://api.trigger.dev", // default; also accepts self-hosted URLs
  // previewBranch: "my-feature",
  refreshAccessToken: getToken,
});

const subscription = client.subscribeToRun("run_your_run_id", {
  onUpdate(run) {
    console.log(run.status, run.metadata, run.output);
  },
  onError: console.error,
  onComplete: () => console.log("Subscription closed"),
});
// Call during your framework's teardown. Repeated calls are safe.
// subscription.unsubscribe();
```

### Async iteration and task types

All three subscription methods return `{ unsubscribe, [Symbol.asyncIterator] }`.
They emit individual, deserialized run objects in feed order. Each Electric
transaction emits the latest merged row once per changed key, after the feed
is up to date. Dates become `Date` objects; payload, output and metadata packets
are decoded, including SuperJSON. Offloaded payload/output packets are fetched
through the run's authorized packet endpoint. Binary SuperJSON values use
`Uint8Array` in the browser. Metadata has core's `Record<string, DeserializedJson>`
type; it is not inferred from `metadata.set` calls in a task.

```ts
// Type-only: your server task module stays out of the browser bundle.
import type { progressTask } from "../trigger/progress";

for await (const run of client.subscribeToRun<typeof progressTask>("run_your_run_id")) {
  console.log(run.payload, run.output); // TaskRunShape<typeof progressTask>
  // Breaking out also unsubscribes.
}
```

Subscriptions start immediately. Attach an iterator synchronously to receive the
initial snapshot. Each subscription allows one iterator; callbacks and that
iterator can observe the same updates. Callback-only use retains no iterator
backlog. Async `onUpdate` callbacks are awaited in order. An iterator that falls
more than 1,024 updates behind closes with an error instead of growing memory
without bound.

### Tags and batches

```ts
const controller = new AbortController();
const tagged = client.subscribeToRunsWithTag(["user:123", "generation"], {
  createdAt: "1h", // Trigger.dev relative duration or ISO timestamp filter
  skipColumns: ["payload", "output"],
  signal: controller.signal,
  onUpdate: (run) => console.log(run.id, run.status),
  onError: console.error,
});
const batch = client.subscribeToBatch("batch_your_batch_id", {
  signal: controller.signal,
  onUpdate: (run) => console.log(run.id, run.status),
});
// Cancel both feeds, including an in-flight HTTP request or token mint wait.
controller.abort();
```

Tag and batch feeds stay open when an individual run completes, since more runs
may arrive. Single-run feeds close after delivering a row with `finishedAt`.
Set `stopOnCompletion: false` to keep a run feed open, or `true` to close a tag or
batch feed on its first finished run. `skipColumns` is accepted by all three
methods and uses core's `RealtimeRunSkipColumns` type. Skipped values are absent
or take the same defaults as core; do not read skipped payload/output fields.
Completed run rows remain available for partial-row merging until teardown.

`onComplete` fires once on normal completion, abort or unsubscribe. Terminal
errors call `onError` once and reject pending/future iterator reads instead.
Exceptions in `onUpdate` terminate the subscription; exceptions in terminal
notification callbacks are ignored because the subscription has already closed.
Always pass `onError` for callback-only use.

A 401 or 403 invokes `refreshAccessToken`, reconnects at the same Electric cursor
and retains the replacement token. Each subscription permits one refresh for its
lifetime; a subsequent auth rejection is terminal. Start a new subscription to
retry after a terminal error. Clients sharing the same refresher deduplicate
concurrent mints. Abort stops waiting without cancelling another subscriber's
shared mint. Other HTTP and network failures are terminal in this release.

### Streams

Read a named stream using a public token scoped to its run. A fresh subscription
replays existing parts, including parts written before the browser connected.
The callback receives each part; updates and iteration receive accumulated,
immutable array snapshots.

```ts
const stream = client.subscribeToStream<string>("run_your_run_id", "text", {
  startIndex: 0, // default: beginning; a positive index sends index - 1 as the cursor
  timeoutInSeconds: 60, // forwarded to the server as Timeout-Seconds
  throttleInMs: 25, // minimum interval between part notifications
  onPart: (part) => console.log("New part:", part),
  onUpdate: (parts) => console.log(parts.join("")),
  onError: console.error,
});
// Alternatively: for await (const parts of stream) { ... }
// stream.unsubscribe();
```

Both v1 SSE messages and v2 batches are supported. Broken connections retry up to
three consecutive times with 100/200/400 ms backoff. Each successfully delivered
record resets that counter. Reconnect sends `Last-Event-ID`, preserving order,
and deduplicates overlapping records within a bounded 5,000-id window. A clean
HTTP stream EOF means completion. HTTP failures are terminal after the same
single auth-refresh allowance used by run subscriptions. Application callback
errors are terminal and never retried. Throttling applies backpressure rather
than dropping parts; abort cancels throttle and retry waits. Accumulated arrays
retain the stream history for this subscription; unsubscribe when it is no longer
needed. Start-index, throttle and timeout values must be finite and non-negative.

### Runs with streams

```ts
const combined = client.subscribeToRunWithStreams<
  typeof progressTask,
  { text: string }
>("run_your_run_id", {
  streamOptions: { throttleInMs: 25 },
  onUpdate(update) {
    console.log(update.run.status, update.streams.text?.join(""));
    if (update.type === "text") console.log(update.chunk);
  },
  onError: console.error,
});
// combined.unsubscribe();
```

This follows core's `RunWithStreamsResult` event shape (`type: "run"` or the
stream key, plus `chunk` for stream events), with a `streams` snapshot of part
arrays. The type is defined locally because core's public barrel does not export
it. Stream keys are discovered from `run.realtimeStreams`, once per key. When
the run finishes, discovered streams drain to EOF before `onComplete` fires,
so late subscribers still receive historical parts. Run and stream callbacks
are serialized. Abort, unsubscribe or any terminal child error closes all feeds.
The stream key `run` is reserved for run events.

### Trigger tasks in the browser

Mint a task-specific trigger token on your authenticated server endpoint:

```ts
// Server only, with TRIGGER_SECRET_KEY configured.
import { auth } from "@trigger.dev/sdk";
const accessToken = await auth.createTriggerPublicToken("progress", {
  expirationTime: "15m",
});
// Return { accessToken } only after authorizing this user to trigger this task.
```

Then use that token in the browser. Trigger tokens are single-use by default;
obtain a new one for each submission.

```ts
import type { progressTask } from "../trigger/progress";

const response = await fetch("/api/trigger-task-token", { method: "POST" });
if (!response.ok) throw new Error("Unable to obtain a trigger token");
const { accessToken } = await response.json();
const triggerClient = createRealtimeClient({ accessToken });
const handle = await triggerClient.triggerTask<typeof progressTask>(
  "progress", { name: "Ada" }, { idempotencyKey: crypto.randomUUID() }
);
console.log(handle.id, handle.publicAccessToken);

// On a separate submission with a fresh trigger token, use the combined helper:
// const { handle, subscription } = await triggerClient.triggerAndSubscribe<
//   typeof progressTask
// >("progress", { name: "Ada" }, {}, { onUpdate: console.log, onError: console.error });
```

`triggerTask` returns `{ id, taskIdentifier, publicAccessToken? }`. It sends the
same string/SuperJSON payload packets as the React trigger hook. Its browser
options are `idempotencyKey` (explicit string), `queue`, `version`, `delay`, `ttl`,
`tags`, `maxAttempts`, `metadata`, `maxDuration` and `signal`.
A POST is never retried after a network error, since it may have started a run.
An explicit 401/403 permits one configured token refresh.

`triggerAndSubscribe` returns `{ handle, subscription }` and uses the response's
`x-trigger-jwt` run read token in a separate client. It requires that header and
never uses the trigger-only credential for reads. Its read client has no token
refresher: for long runs, use `handle.id` with a client whose server endpoint can
mint replacement run read tokens. The helper's fourth argument accepts the usual
single-run subscription callbacks, signal and skip options.

### Svelte 5

Install `svelte@^5.60.2` in a Svelte 5 app. The optional `/svelte` export provides
`createRealtimeRun`, `createRealtimeStream`, `createRealtimeRunsWithTag` and
`setTriggerAuth` / `getTriggerAuth`. Call factories during component initialization.
They return a reactive object with `data`, `error`, `isLoading` and `isComplete`.
Keep that object intact when reading its properties so Svelte tracks updates.

```svelte
<script lang="ts">
  import { createRealtimeRun } from "trigger-realtime-browser/svelte";
  import type { progressTask } from "../trigger/progress";

  // accessToken is a scoped public read token from your server.
  let { runId, accessToken } = $props<{ runId: string; accessToken: string }>();
  const state = createRealtimeRun<typeof progressTask>(
    () => runId,
    () => ({ accessToken })
  );
</script>

{#if state.error}<p>{state.error.message}</p>{/if}
<p>{state.data?.status ?? "Waiting for run"}</p>
```

A parent can call `setTriggerAuth(() => ({ accessToken, refreshAccessToken }))`
during initialization. Descendants can omit the auth argument and inherit that
getter through Svelte context. Missing context throws a descriptive error.
Explicit auth always takes precedence. Auth lives in the component tree, never
a global token shared between server requests.

```ts
const text = createRealtimeStream<string>(() => runId, "text", auth, {
  startIndex: 0, throttleInMs: 50,
}); // text.data is readonly string[]
const runs = createRealtimeRunsWithTag<typeof progressTask>("user:123", auth, {
  createdAt: "1h", skipColumns: ["payload"],
}); // runs.data is readonly TaskRunShape<typeof progressTask>[]
```

`auth` accepts a client configuration or a getter returning one. Identifiers,
stream keys, and tags accept values or getters; use getters for reactive inputs.
Changes reset state, close the old subscription and subscribe again. Effect
teardown closes subscriptions on unmount. The package supplies separate compiled
browser and server modules, so SSR never opens subscriptions.

### Vue

Install `vue@^3.3` in a Vue app. Call composables synchronously in component
`setup()`. Each returns `data`, `error`, `isLoading` and `isComplete` as shallow
refs. Vue unwraps these refs in templates.

```vue
<script setup lang="ts">
import { useRealtimeRun } from "trigger-realtime-browser/vue";
import type { progressTask } from "../trigger/progress";

const props = defineProps<{ runId: string; accessToken: string }>();
const { data: run, error } = useRealtimeRun<typeof progressTask>(
  () => props.runId,
  () => ({ accessToken: props.accessToken })
);
</script>

<template>
  <p v-if="error">{{ error.message }}</p>
  <p>{{ run?.status ?? "Waiting for run" }}</p>
</template>
```

`useRealtimeStream<string>(runId, streamKey, auth, options)` and
`useRealtimeRunsWithTag<typeof progressTask>(tag, auth, options)` match their
Svelte counterparts. All identifiers and auth accept a value, ref, or getter.
Changing those inputs resets state and resubscribes. Watcher cleanup cancels the
previous subscription; `onScopeDispose` closes it on unmount. Network subscriptions
start on mount, so server rendering performs no requests.

`useTaskTrigger` uses a public **trigger** token, scoped by your server to the task:

```ts
import { useTaskTrigger } from "trigger-realtime-browser/vue";

const { submit, handle, error, isLoading } = useTaskTrigger<typeof progressTask>(
  "progress", () => ({ accessToken: props.triggerToken })
);
// Call in an event handler. The promise rejects on errors; catch it there.
try {
  await submit({ name: "Ada" }, { idempotencyKey: crypto.randomUUID() });
  console.log(handle.value?.id);
} catch (cause) {
  console.error(cause); // error.value also contains the failure
}
```

Submission options match core `triggerTask`. Unmount aborts pending requests.
Only the latest submission updates the refs; every submission still returns its
own promise. Aborting a POST cannot undo a task already accepted by the server.
Use the returned run ID with a separately authorized read token to watch progress.

### Adapter state and options

For runs, `data` starts as `undefined`; tags and streams start as empty arrays.
Tag data replaces runs by ID in first-seen order. It accumulates observed runs;
core does not emit deletion or shape-reset events to remove them. Stream data contains accumulated
parts from the requested start index. `isLoading` means waiting for the first
update; it becomes false on an update, error or completion. `isComplete` means
the subscription closed normally, including an external abort. Errors populate
`error` and leave the last data available. An undefined run ID or tag pauses the
subscription and resets state without connecting.

Adapter options are fixed for the factory's lifetime. Run/tag options forward
`signal`, `stopOnCompletion`, `skipColumns`, and tag `createdAt` to core. Stream
options forward `signal`, `startIndex`, `timeoutInSeconds`, `throttleInMs` and
`onPart`. Notification callbacks are replaced by reactive state. Transport,
refresh, retry and stream resume behavior are the same as the vanilla client.
Type-only task imports preserve payload/output typing without importing server
code. Metadata retains core's record type. Neither framework is required by the
vanilla entry or by the other adapter.

### Raw connection

The milestone 1 API remains available: `openRunConnection(runId, { signal,
skipColumns, query })` returns one successful `Response`. Consume or cancel its
body. The caller owns cursor management and polling for this low-level method.
HTTP errors throw `RealtimeApiError` with a numeric `status` and the structural
`TriggerApiError` name recognized by core. Subscription HTTP errors use the same
class. Raw connections allow one auth refresh per request.

## Demo steps

1. Run the setup commands above. `npm test` exercises real HTTP connections on
   loopback; no Trigger.dev credentials are needed for these checks.
2. Run `npm run check:browser` to bundle the consumer fixture through the package
   export in minified and unminified form. Both must contain no Node globals,
   builtins or external runtime imports.
3. For a Cloud smoke test, start a task in your own Trigger.dev project, expose
   the scoped token endpoint above, and paste the usage into your frontend.
   Replace `run_your_run_id` and watch status, metadata and output updates.
   Use `previewBranch` if the run belongs to a preview environment.
4. Try the tag/batch snippet with appropriate read scopes, then abort its controller
   while a live request is waiting and observe cancellation.
5. Subscribe to a task's named stream after it has already written parts. Confirm
   history arrives, then interrupt the network and restore it to observe resume.
6. Expose the trigger-token endpoint above, call `triggerAndSubscribe` with a fresh
   token, and watch the returned run complete. The automated loopback tests force
   a socket drop for v1/v2 streams and verify trigger-to-read token handoff.
   Full live-update example apps arrive in milestone 5.
7. Run `npm test -- --project adapters` to mount Svelte and Vue components against
   the mock HTTP server. The tests watch state updates, change run IDs and tokens,
   and verify the live request closes on unmount. To try a live adapter, use the
   snippets above in your app with the same scoped read-token endpoint.

A Cloud smoke test requires your own project and tokens and is not part of the
automated test suite.

## Audit and CI

See [DESIGN.md](DESIGN.md) for the reason this milestone uses a small independent
transport rather than importing `ApiClient` at runtime.

```sh
npm run audit:core
# Optional, with the upstream reference checkout alongside this repo:
npm run audit:core -- ../repo/packages/core/src/v3/index.ts
```

These diagnostic commands record the upstream graph, including builtin edges,
source sizes and global-reference candidates, in `docs/core-*-audit.json`.
They intentionally externalize Node builtins to finish inspecting the graph;
that does not constitute a passing browser build. The separate CI acceptance
script uses `platform: browser` with no externals, aliases, globals or polyfills,
and scans the final JavaScript syntax for `node:`, `process` and `Buffer`.
CI runs lint, typecheck, tests, the ESM/declaration build, browser checks and a
package dry run on pushes and pull requests.

MIT licensed. No changes are made to the upstream Trigger.dev checkout.
