# Realtime with vanilla JavaScript

Subscribe to Trigger.dev runs from a browser without React. Use a scoped public
token from your server, never a Trigger.dev secret key. The library supports
callbacks, async iteration, tag and batch feeds, stream history, and task types.

## Install

This package is not yet on npm. Run `npm pack` in this repository and install the
resulting tarball plus `@trigger.dev/core@^4.9` in your application. Import
`createRealtimeClient` from `trigger-realtime-browser` in your browser bundle.
For an import-map page, use the [vanilla example](../../examples/vanilla-html).
It prepares a self-contained ESM bundle from the local package.

## Authentication

Create tokens in an authenticated server route using the public SDK:

```ts
import { auth } from "@trigger.dev/sdk";

// First check that the current user may read this run.
const accessToken = await auth.createPublicToken({
  scopes: { read: { runs: [authorizedRunId] } },
  expirationTime: "15m",
});
// Return { accessToken } with Cache-Control: no-store.
```

Keep your secret key in server environment variables. For tag subscriptions,
authorize the tag first and use `scopes: { read: { tags: [authorizedTag] } }`.
The example endpoint demonstrates a session-scoped tag for local use.

## Subscribe to a run

```js
import { createRealtimeClient } from "trigger-realtime-browser";

async function readToken() {
  const response = await fetch("/api/realtime-token", { method: "POST" });
  if (!response.ok) throw new Error("Unable to get read token");
  return (await response.json()).accessToken;
}
const client = createRealtimeClient({
  accessToken: await readToken(),
  refreshAccessToken: readToken,
});
const controller = new AbortController();
const subscription = client.subscribeToRun(runId, {
  signal: controller.signal,
  onUpdate(run) {
    document.querySelector("#status").textContent = run.status;
    document.querySelector("#progress").value = Number(run.metadata?.progress ?? 0);
  },
  onError: (error) => console.error(error),
  onComplete: () => console.log("Run finished"),
});
window.addEventListener("pagehide", () => controller.abort(), { once: true });
// Or call subscription.unsubscribe(); repeated calls are safe.
```

A run feed closes when the run finishes by default. Set `stopOnCompletion: false`
to keep watching. `skipColumns` can omit payload/output from the feed. A configured
refresh callback reconnects once on an authentication failure. Network failures
follow the underlying transport's retry behavior; onError reports terminal errors.

## Async iteration and task types

```ts
import type { progressTask } from "../../trigger/demo";

for await (const run of client.subscribeToRun<typeof progressTask>(runId)) {
  console.log(run.output, run.metadata);
}
```

Import tasks with `import type` so SDK worker code stays out of the browser.
Use either callbacks or iteration for a subscription. See the README for queue
and backpressure behavior.

## Tags and batches

```js
const byTag = client.subscribeToRunsWithTag("user:123", {
  createdAt: "1h",
  onUpdate: (run) => console.log(run.id, run.status),
});
const batch = client.subscribeToBatch(batchId, {
  onUpdate: (run) => console.log(run.id, run.status),
});
```

Each callback receives one changed run. Keep a Map keyed by run.id to render a
list. These feeds remain open until unsubscribed. Tokens need matching read scopes.

## Streams

```js
const text = client.subscribeToStream(runId, "text", {
  startIndex: 0,
  onUpdate: (parts) => { document.querySelector("#text").textContent = parts.join(""); },
  onError: console.error,
});
```

`onUpdate` receives accumulated parts; `onPart` receives each new part. Resume
uses Last-Event-ID after a network drop. Start at zero for history, including
parts written before connecting. `subscribeToRunWithStreams` combines run updates
and stream arrays; see the README for typed usage and stream limits.

## Trigger from the browser

Your server can call `auth.createTriggerPublicToken("my-task")` after authorizing
the request. It returns a one-time trigger token. Use it to create a separate
client and call `triggerTask("my-task", payload)`. The response includes the run
ID and, when supplied by Trigger.dev, a run read token. `triggerAndSubscribe`
uses that read token automatically. Do not reuse a consumed trigger token or
blindly retry a failed POST. The examples request a fresh token for each click.

## Framework adapters

Svelte 5 and Vue are optional peers, available from `/svelte` and `/vue`.
They reuse this client and dispose subscriptions when the component or scope
ends. Reactive run IDs and token configuration replace the previous subscription.
See [README.md](../../README.md) for complete adapter usage and lifecycle behavior.
