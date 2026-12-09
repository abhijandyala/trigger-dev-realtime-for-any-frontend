# Vanilla HTML example

See [the shared setup and demo steps](../README.md). `index.html` uses one module
script and an import map. It subscribes by session tag, reads the latest LLM
stream from index zero, and submits progress tasks with fresh trigger tokens.
It uses textContent for run data and cancels subscriptions on pagehide.

`npm run examples:prepare` builds the local unpublished package into a browser
ESM file and copies this page to the SvelteKit static directory. Then visit
http://127.0.0.1:5173/vanilla/index.html. The page needs the same-origin token
endpoint, so opening it via file:// or an unrelated static server will not work.
No CDN or unpublished npm version is assumed. The library bundle is prepared
once; this HTML has no page build step.
