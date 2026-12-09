# trigger-realtime-browser

A framework-agnostic browser client for Trigger.dev Realtime. ESM only, with
TypeScript declarations and no Node polyfills.
This is an independent package, outside the `@trigger.dev` scope.

[Trigger.dev #1507](https://github.com/triggerdotdev/trigger.dev/issues/1507)
asks for realtime outside React.
[#4711](https://github.com/triggerdotdev/trigger.dev/issues/4711) describes a
SvelteKit browser build failure. This project starts with a transport that can
pass a strict browser bundle check.

**Milestones 1 and 2 of 5:** browser-safe transport, token refresh, run/tag/batch
subscriptions, core import audit and CI. Streams, task triggering, Svelte/Vue
adapters and full example apps remain later milestones.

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
   Full live-update example apps arrive in milestone 5.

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
