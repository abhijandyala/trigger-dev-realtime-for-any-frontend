# Live Realtime examples

Two frontends use the same Trigger.dev Cloud project: a Svelte 5 page that
triggers progress and LLM tasks, and a vanilla HTML page that watches the
session's runs by tag and can start progress runs itself. The SvelteKit server
mints tokens with `@trigger.dev/sdk`; neither browser gets a secret key.

## Setup

Use Node 22.22.2+ or Node 24.15+ and npm. From the repository root:

```sh
npm ci
npm run examples:prepare
cp examples/trigger/.env.example examples/trigger/.env
cp examples/sveltekit/.env.example examples/sveltekit/.env
```

In Trigger.dev Cloud, create a project and copy its project ref and Development
secret key. Put `TRIGGER_PROJECT_REF` and `TRIGGER_SECRET_KEY` in the task
project's `.env`; put the same secret key in SvelteKit's `.env`. Add an
`OPENAI_API_KEY` in the task project's `.env` for the LLM task. `OPENAI_MODEL`
can override the default model. Keep every secret server-side. The checked-in
`.env.example` files contain placeholders and real `.env` files are ignored.

Terminal 1, at the repository root:

```sh
npm run dev --workspace @realtime-example/tasks
```

The pinned Trigger.dev v4 CLI prompts you to log in on first use. Confirm the
Cloud project and leave the worker running. It discovers `src/trigger/demo.ts`:
`browser-progress` calls `metadata.set(...).flush()` every half second;
`browser-llm` pipes text deltas from OpenAI through `streams.pipe("text", ...)`.
The LLM task has one attempt and a 300-token response cap.

Terminal 2:

```sh
npm run dev --workspace @realtime-example/sveltekit
```

Open http://127.0.0.1:5173 using the same hostname for both pages. Click
**Generate**. The browser requests a fresh one-time trigger token for each task,
submits the tasks, then renders run metadata and the `text` stream through the
Svelte adapter. The tag feed lists every run in the session. Failed task status
is shown in the page; inspect the run in Cloud for task-side errors.

Open **Watch these runs in plain HTML** at `/vanilla/index.html` in a second tab.
Its import map points to `/vendor/realtime.js`, generated from the local package
by `examples:prepare`. The HTML itself needs no build or framework. The same
HttpOnly cookie gives both tabs the same session tag and tag-scoped read token.
Click **Start a progress task** here to see both pages update their session lists.
To run only the progress demo, use this button without an OpenAI key.

## Repeatable demo

1. Keep both pages visible and click Generate in Svelte. Watch the progress bar
   and streamed response while the vanilla page receives the same run IDs.
2. Start another run. The feeds retain runs from the last hour, and the vanilla
   page displays the newest progress and LLM runs.
3. Reload the vanilla page after text has started. Stream history is read from
   index zero before live parts, so previously emitted text appears too.
4. Briefly toggle DevTools Offline and restore the connection during a long
   response. The client resumes stream reads with Last-Event-ID; deterministic
   reconnect ordering is also covered by the library's mock-server tests.
5. Close the tab or navigate away. Svelte effects and the vanilla AbortSignal
   close their subscriptions. Refreshing tokens uses the same tag scope.
6. Run `npm run check:size` and `npm run check:browser` at the root. Show the
   separate budgets and six browser bundles, including both adapters.
7. Run `npm run examples:check` and `npm run examples:build` to verify the
   type-only task imports and SvelteKit's browser/SSR resolution.

## Token boundary

`POST /api/token` rejects foreign origins, validates the task allowlist, and
uses an HttpOnly, SameSite=Strict session cookie. Read tokens are restricted to
that session's tag and expire after 15 minutes. Trigger tokens permit only one
selected example task, expire after five minutes, and use the SDK's default
one-time-use behavior. Responses are marked `Cache-Control: no-store`.
The read client can fetch a replacement token after authentication expires.

This is a local development demo, not a public anonymous task runner. Add
application authentication, authorization, input controls and rate limits
before deploying the token endpoint. The session cookie does not constrain
what tags a malicious holder of a trigger token can submit. Choose your
SvelteKit production adapter when hosting; adapter-auto is used for local setup.

## Troubleshooting

- Token endpoint 503: set the SvelteKit secret key and restart Vite.
- Token endpoint 502: verify the secret key and Cloud availability.
- Runs stay queued: the Trigger.dev development worker must be running against
  the same project and environment as the server's secret key.
- LLM task fails: check the OpenAI key, model access and quota in the task worker.
- Empty tag feed: use the link from Svelte and the same browser session/hostname.
- Missing `/vendor/realtime.js`: rerun `npm run examples:prepare` from the root.

The examples have been built and typechecked locally. A live Cloud demo needs
your own credentials; CI does not mint tokens or call paid model APIs.
Before recording, complete the steps above against a real Cloud project:
progress over the tag feed, LLM text over `subscribeToStream`, and task creation
with a public trigger token. Endpoints and headers have only been exercised
against loopback servers so far.

The pinned 4.9.0 CLI has a critical `tar` audit finding through its development
dependencies, including `c12`/`giget`. The registry's latest CLI, 4.9.4, was also
checked in an isolated lockfile and still reports the critical finding, so the
pin is unchanged. These dependencies are not shipped in the browser library.
Recheck `npm audit` and CLI releases before publishing; Dependabot can flag
the examples even though they are private workspaces.
