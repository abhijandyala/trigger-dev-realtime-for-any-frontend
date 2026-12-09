# trigger-realtime-browser

A framework-agnostic browser transport for Trigger.dev Realtime. ESM only, with
TypeScript declarations and no runtime JavaScript dependencies or Node polyfills.
This is an independent package, outside the `@trigger.dev` scope.

[Trigger.dev #1507](https://github.com/triggerdotdev/trigger.dev/issues/1507)
asks for realtime outside React.
[#4711](https://github.com/triggerdotdev/trigger.dev/issues/4711) describes a
SvelteKit browser build failure. This project starts with a transport that can
pass a strict browser bundle check.

**Milestone 1 of 5:** client configuration, a raw run connection, public-token
refresh, a core import audit and CI. Callback/async-iterable subscriptions,
run deserialization, tag and batch subscriptions, stream reading, triggering,
and Svelte/Vue adapters are later milestones. This release does not yet offer
`subscribeToRun` or manage Electric polling for you.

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

const controller = new AbortController();
try {
  const response = await client.openRunConnection("run_your_run_id", {
    signal: controller.signal,
    skipColumns: ["payload", "output"],
    query: new URLSearchParams({ offset: "-1" }),
  });
  // One raw Electric response, not a deserialized run or an SSE stream.
  console.log(await response.json());
} finally {
  controller.abort();
}
```

`openRunConnection` returns a successful `Response`; consume or cancel its body
to release the connection. `query` forwards Electric parameters such as `offset`,
`handle` and `live`. The caller currently owns cursor management and polling.
HTTP errors throw `RealtimeApiError` with a numeric `status`. A 401 or 403 invokes
the configured refresher and retries once; another rejection is terminal.
Successful refreshes are retained for subsequent requests. Clients sharing the
same refresher function deduplicate concurrent mints. Network errors propagate
without retries. Aborting also stops waiting for a mint without cancelling a
mint needed by another connection.

## Demo steps

1. Run the setup commands above. `npm test` exercises real HTTP connections on
   loopback; no Trigger.dev credentials are needed for these checks.
2. Run `npm run check:browser` to bundle the consumer fixture through the package
   export in minified and unminified form. Both must contain no Node globals,
   builtins or external runtime imports.
3. For a Cloud smoke test, start a task in your own Trigger.dev project, expose
   the scoped token endpoint above, and paste the usage into your frontend.
   Replace `run_your_run_id` and inspect the raw Electric change messages.
   Use `previewBranch` if the run belongs to a preview environment.
4. Abort the controller while a live request is waiting and observe cancellation.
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
