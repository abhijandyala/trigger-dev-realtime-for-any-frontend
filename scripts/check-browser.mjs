import { build } from "esbuild";
import { assertBrowserSafe } from "./browser-safety.mjs";

// No aliases, externals, define replacements, injected globals or polyfills.
for (const minify of [false, true]) {
  const result = await build({
    entryPoints: ["fixtures/browser.ts"],
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "es2022",
    write: false,
    metafile: true,
    minify,
  });
  for (const output of result.outputFiles) assertBrowserSafe(output.text);
  for (const output of Object.values(result.metafile.outputs)) {
    if (output.imports.length) throw new Error("Browser bundle has unresolved runtime imports");
  }
  console.log(
    `Browser safety passed (${minify ? "minified" : "unminified"}, ${result.outputFiles[0].contents.byteLength} bytes)`
  );
}
