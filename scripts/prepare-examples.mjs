import { build } from "esbuild";
import { mkdir, copyFile } from "node:fs/promises";
import { assertBrowserSafe } from "./browser-safety.mjs";

await mkdir("examples/sveltekit/static/vendor", { recursive: true });
await mkdir("examples/sveltekit/static/vanilla", { recursive: true });
const result = await build({
  entryPoints: ["dist/index.js"],
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "es2022",
  minify: true,
  write: false,
});
assertBrowserSafe(result.outputFiles[0].text);
const { writeFile } = await import("node:fs/promises");
await writeFile("examples/sveltekit/static/vendor/realtime.js", result.outputFiles[0].contents);
await copyFile("examples/vanilla-html/index.html", "examples/sveltekit/static/vanilla/index.html");
