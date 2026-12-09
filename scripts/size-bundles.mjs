import { build } from "esbuild";
import { mkdir } from "node:fs/promises";
import { assertBrowserSafe } from "./browser-safety.mjs";

await mkdir(".size-limit", { recursive: true });
for (const [name, entry] of Object.entries({
  core: "trigger-realtime-browser",
  svelte: "trigger-realtime-browser/svelte",
  vue: "trigger-realtime-browser/vue",
})) {
  const result = await build({
    stdin: { contents: `export * from "${entry}";`, resolveDir: process.cwd() },
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "es2022",
    minify: true,
    write: false,
    // Measure our adapter and transport, excluding the app's existing framework runtime.
    external: ["svelte", "svelte/*", "vue"],
  });
  const { writeFile } = await import("node:fs/promises");
  assertBrowserSafe(result.outputFiles[0].text);
  await writeFile(`.size-limit/${name}.js`, result.outputFiles[0].contents);
}
