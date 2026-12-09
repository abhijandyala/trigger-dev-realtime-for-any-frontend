# Browser transport boundary

## Decision

Milestone 1 uses an independent, typed HTTP transport for the public run feed.
It does not import core JavaScript at runtime or access unexported package
internals. `RealtimeRunSkipColumns` is imported only as a type from the supported
`@trigger.dev/core/v3` export. The peer range is `^4.9`; the development lockfile
uses 4.9.0 so checks cover the range's floor.

The planned `ApiClient`/`RunSubscription` runtime import cannot meet the required
browser check. A direct `ApiClient` import from published core 4.9.0 fails on
`node:http2`. Even guarded `process` and `Buffer` references violate this
project's explicit acceptance rule. Core does not export
`v3/apiClient/index` or `v3/apiClient/runStream` as narrower subpaths. Reaching
into `dist`, marking imports external, rewriting environment variables or
inserting polyfills would put those problems into consumers' builds.

This is the plan's fallback: a small wrapper at the HTTP connection boundary
used by `apiClient/runStream.ts`, rather than copying its entire subscription
implementation. It follows the public run route and the headers used by
`ApiClient.subscribeToRun` and `zodShapeStream`. It is not a substitute for the
full ApiClient surface. The wrapper is independently implemented against that
wire contract; no upstream source files are vendored into the package.

## Audit evidence

Reference checkout: `triggerdotdev/trigger.dev` at
`b07bb4d53a02c32f4b8ed5f56cd3c24ceb75a00c`. Published package: core 4.9.0.

The checked-in reports list every discovered input module grouped by package,
builtin import edges with their importers, and files containing candidate
`process`/`Buffer` references. Counts and bytes describe the input graph before
tree shaking, not the size shipped to a browser. Global candidates are a text
search and can include comments or guarded branches.

- [Published barrel audit](docs/core-published-audit.json): 559 input modules.
  `node:http2` comes from `@s2-dev/streamstore`'s S2 transport. The graph also
  contains a `node:crypto` import in core's friendly ID module; esbuild can
  eliminate its unreachable browser branch, but the edge is still recorded.
- [Source barrel audit](docs/core-source-audit.json): 557 discovered modules.
  The strict browser build reports `node:http2` and a missing generated
  `src/v3/vendor/superjson.mjs`. The diagnostic graph externalizes that missing
  artifact as well as builtins and explicitly records the omission. The
  published report includes the generated superjson bundle, so it supplies
  the complementary view of that dependency.

Notable inputs in the published graph include Zod (1,005,226 source bytes),
core (794,288), S2 (344,738), OpenTelemetry semantic conventions (340,777),
JOSE (140,776), protobuf runtime (124,921), and Electric (74,312).
The JSON report enumerates all remaining packages and paths as well.
`utils/getEnv` imports `std-env`, whose browser bundle retains environment
access. `utils/ioSerialization` reaches `apiClientManager-api`, attribute helpers
and OpenTelemetry APIs, and imports core's generated superjson bundle.
`imports/superjson` registers Buffer serialization. Keeping only a run client
export does not turn those transitively reachable runtime modules into a clean
browser surface.

The reference SDK has `src/v3/index-browser.mts`, but its package exports do not
point to that file. This observation does not prove the cause of #4711, and this
standalone package does not change the SDK's export map.

## Authentication and ownership

The configuration mirrors the React hook's public-token, base URL and preview
branch options. Tokens are held in the client closure, never in URLs or error
messages. Headers match core 4.9.0: `trigger-version: 4.9.0`,
`x-trigger-electric-version: 1.0.0-beta.1`, and
`x-trigger-api-version: 2025-07-16`. A preview branch uses `x-trigger-branch`.
The configured HTTP(S) base URL can include a self-hosted path prefix.

Refresh deduplication follows core's `refreshAccessTokenOnce`: a WeakMap keyed
by the callback shares only pending mints. Failed and successful entries both
clear. A later request can mint again. This implementation additionally turns
synchronous callback throws into rejected promises. Each rejected connection
gets at most one auth retry, and later requests retain the refreshed token.
An abort stops waiting without cancelling a shared mint. Failed HTTP responses
are cancelled before retrying or throwing, and successful bodies belong to the
caller. No general network retry policy is introduced in this milestone.

## Verification and subscription boundary

The browser check bundles a fixture importing the built package by its public
name, with esbuild's browser platform and no aliases, defines, injected globals,
externals or polyfills. It checks both minified and unminified output syntax,
rejects Node globals and `node:` specifiers, and rejects surviving runtime
imports. Negative tests verify that the guard rejects those references and that
esbuild rejects prefixed and unprefixed builtins. Transport tests use an actual
local HTTP server and native fetch.

Milestone 2 adds run, tag and batch subscriptions over the same authenticated
request boundary. The run feed is Electric JSON long polling, not SSE. Tests use
an actual loopback HTTP server with Electric headers, chunked snapshots, partial
updates and live polls. Reusing the upstream stream-SSE fixtures would test the
wrong protocol. Milestone 3 adds stream SSE resume and public-token task triggering.
Adapters and full examples remain milestones 4 and 5. No Cloud end-to-end test
has been run.

## Subscription implementation

Two runtime dependencies are necessary to avoid maintaining independent copies
of Electric's wire protocol and SuperJSON's serialization format:
`@electric-sql/client` (the same public client used by core) owns schema decoding,
cursor/handle tracking, long polling and 409 shape rotation. `superjson` decodes
payload/output/metadata without core's Node-only imports. Both are exercised by
the existing strict browser check. Core remains a type-only peer at `^4.9`.
The raw connection API remains intact.

The shape layer mirrors `ReadableShapeStream` in core: merge partial updates by
key, retain pending keys across snapshot pages, and publish each changed key once
when up to date. Shape rotation clears both rows and pending keys. Deletes remove
cached rows without emitting a run, matching the run-only output surface. Tag
and batch subscriptions publish individual runs, leaving presentation sorting to
the consumer. Each row maps to core's `TaskRunShape`, including status helpers,
dates, decoded packets, metadata and errors. Offloaded packets use the public
run-scoped packet URL endpoint with a 404 fallback to core's legacy packet route;
only the authenticated API requests carry tokens, never the storage download.
The SuperJSON custom `buffer` type decodes to browser-native `Uint8Array` using
an isolated serializer instance, without registering globals.

Callbacks and one optional iterator share a single pump. Async update callbacks
are awaited before iterator delivery. No iterator queue exists for callback-only
subscriptions; attached iterators have a 1,024-update backlog limit. Subscriptions
are hot, so iterators must attach synchronously to receive the initial snapshot.
Abort, repeated unsubscribe, iterator return, completion and terminal errors all
use one teardown path. It aborts HTTP/packet downloads, detaches the Electric
subscriber, removes external listeners, clears shape state and wakes readers.
Single-run completion follows core's `finishedAt` check. Tag and batch feeds
remain open unless explicitly configured otherwise.

Each subscription gets one auth refresh budget across all polls, not a fresh
budget per HTTP request. Refresh preserves the Electric URL/cursor and uses the
milestone 1 shared mint ownership. Terminal HTTP errors retain core's structural
`TriggerApiError` name. Electric network backoff is disabled for this milestone:
network and other HTTP failures surface to the consumer immediately, preserving
the transport's existing explicit retry policy. Stream reconnection has its own milestone 3 retry policy. Tests also verify 409 shape rotation, packet
handling, callback failures and compile-time task inference.


## Streams and public triggering

Milestone 3 extends the HTTP fallback using the public
`/realtime/v1/streams/:runId/:streamKey` and
`/api/v1/tasks/:taskId/trigger` endpoints. It still imports only core types.
`eventsource-parser` is a direct runtime dependency, matching core's parser,
so split UTF-8 chunks, CRLF, multiline events and SSE framing are not reimplemented.
Both core 4.9 stream formats are decoded: v1 JSON-or-text events and v2 batch
records containing JSON `{ data, id }` envelopes. S2 command records advance
the cursor without emitting application parts.

Stream reads retry transport failures with bounded exponential backoff, resuming
from the last delivered record. Clean EOF completes; HTTP, malformed-payload and
application callback failures are terminal. Each stream shares one auth refresh
budget across reconnects. An overlap window of 5,000 event/record IDs prevents
replayed parts from appearing twice. Stream snapshots accumulate all delivered
parts. The throttle helper follows the React queue's ordered notification goal,
but uses awaited, abortable pacing instead of detached scheduled flushes. This
applies backpressure and guarantees no pending final flush is lost on EOF.

The merged subscription emits core-style discriminated run/part events with
additional accumulated `streams` arrays. Core's `RunWithStreamsResult` is not
exported from the public v3 barrel, so its small type is mirrored locally. Child
streams are discovered from run rows and start from history, including after a
completed run's initial snapshot. Completion waits for all discovered streams;
a failure or user cancellation closes all children. Serialized notification
promises preserve callback ordering without parallel callback execution.

Trigger payloads match the React hook's string and SuperJSON packet encoding.
The intentionally limited browser options accept explicit idempotency strings,
not server helpers that require crypto imports. Queue names and version options
map to API `queue.name` and `lockToVersion`. No automatic network retry is allowed
for POST because a disconnected response can hide an accepted trigger. A trigger
handle uses the server's `x-trigger-jwt` header; the submit-and-subscribe helper
creates an isolated read client with that token. Missing read tokens cause a clear
helper error, while trigger-only use can still return the run ID. The helper does
not attach the trigger-token refresher to the read client, since those scopes
have different owners. Long-lived read token renewal uses an explicitly configured
read client. Tests use loopback servers, not Trigger.dev Cloud credentials.
