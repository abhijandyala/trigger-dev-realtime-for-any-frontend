# Browser realtime client design

## Why the core barrel cannot be imported

The published `@trigger.dev/core/v3` 4.9.0 barrel reaches `node:http2` through
S2's transport, environment access through `std-env`, and `Buffer` serialization
in core's generated SuperJSON bundle. Its graph also includes OpenTelemetry
and server-side API helpers. Core does not export narrower ApiClient or
RunSubscription subpaths. Importing private `dist` paths would couple consumers
to unsupported internals.

The client therefore uses an independently implemented HTTP wrapper with only
type imports from the public core export. The peer range is `^4.9`, and tests
use 4.9.0 as the compatibility floor. No upstream source files are vendored.
`npm run audit:core` reproduces the published graph report; passing the reference
checkout's `packages/core/src/v3/index.ts` audits the source graph. Reports in
`docs/core-*-audit.json` stay outside the published tarball. The strict browser
check bundles every public entry without Node polyfills or external dependencies
and scans minified and unminified output for Node globals and builtin imports.

## Wire contract

Run, tag and batch feeds use `/realtime/v1/runs/:id`, `/realtime/v1/runs` and
`/realtime/v1/batches/:id`. These are Electric JSON long polls, not SSE.
`@electric-sql/client` owns schema decoding, cursors, handles and 409 shape
rotation. The client merges partial rows by key and emits changed runs when a
snapshot is up to date. Deletes remove cached rows without emitting a run.
Tag and batch feeds emit individual runs rather than sorted snapshots.

Rows map to core's `TaskRunShape`, including dates, status helpers, errors and
decoded packets. An isolated `superjson` instance decodes packets; its custom
buffer type becomes `Uint8Array`. Offloaded packets use the run-scoped packet
URL endpoint with a legacy-route fallback on 404. Storage downloads never
receive the API bearer token.

Streams use `/realtime/v1/streams/:runId/:streamKey` with `eventsource-parser`.
Both v1 events and v2 batch envelopes are supported. Network failures retry
with bounded backoff and `Last-Event-ID`; a 5,000-ID overlap window suppresses
replayed parts. Clean EOF completes. Protocol, HTTP and callback errors are
terminal. History accumulates in one array, with independent snapshots created
only for update callbacks or an attached iterator. `onPart`-only readers avoid
copying history on each token. Throttling provides awaited, abortable pacing.

Task triggering posts string or SuperJSON packets to
`/api/v1/tasks/:taskId/trigger`. String idempotency keys use Web Crypto SHA-256,
matching core outside a task, including its 64-character passthrough and empty
key omission. Queue names and versions map to `queue.name` and `lockToVersion`.
Network failures never retry a POST because the task may already have started.
Protocol header constants mirror core 4.9.0 and must follow the peer floor.

## Auth and refresh

Servers mint scoped public tokens; the client holds them in a closure and sends
them only in authorization headers. Base URLs support self-hosted path prefixes;
preview branches use `x-trigger-branch`. One 401/403 refresh is allowed per
subscription across all polls or reconnects. A WeakMap shares pending refreshes
by callback identity, clears both successes and failures, and permits later
mints. Aborting a subscriber stops its wait without cancelling a shared mint.

Trigger tokens and read tokens have different owners. `triggerAndSubscribe`
uses the response's `x-trigger-jwt` in an isolated read client and requires that
header. Long-lived reads need a separately configured read-token refresher.
The examples keep secret keys in the worker and SvelteKit server and mint
short-lived session-tag read tokens and allowlisted one-time trigger tokens.

## Subscription lifecycle

Callbacks and one optional iterator share a hot subscription pump. Iterators
must attach synchronously to receive the initial snapshot. Async callbacks are
awaited before iterator delivery. Callback-only subscriptions allocate no
iterator backlog; attached iterators have a 1,024-update limit.

Abort, unsubscribe, iterator return, completion and terminal errors share one
teardown path. It cancels requests, detaches listeners and wakes waiting
readers. Repeated unsubscribe is safe. Single-run feeds stop on `finishedAt`
by default; tag and batch feeds stay open. Electric network backoff is disabled
so feed failures surface immediately. Stream reads have the bounded retry
policy described above. Merged run/stream subscriptions discover streams from
run rows, read their history, serialize notifications and wait for all child
streams before completing. Cancellation or failure closes every child.

## Adapters

Optional `/svelte` and `/vue` exports own reactive state and lifecycle only.
Svelte factories use `$state`, getter inputs and `$effect` cleanup, with auth
stored in component context. Compiled client/server exports support SSR without
starting subscriptions. Vue composables use shallow refs, reactive inputs and
watcher cleanup plus `onScopeDispose`; subscriptions start after mount.
Both ignore stale notifications and reset state when inputs change. Tag
adapters accumulate observed runs by ID, not an authoritative database snapshot.
Task submissions abort on unmount and only the latest can change visible state.
Aborting a submission cannot undo server-side execution.

Tests exercise loopback Electric and SSE servers, mounted components, SSR and
public package exports. Size budgets cover core and both adapters. The examples
are built and typechecked locally; Trigger.dev Cloud behavior has not been
verified. Follow `examples/README.md` with real credentials before recording
the demo, including tag progress, stream history and public-token triggering.
