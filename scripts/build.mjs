import { build } from "tsup";
import { compileModule } from "svelte/compiler";
import { readFile, writeFile, rename, unlink } from "node:fs/promises";

await build({
  entry: { index: "src/index.ts", vue: "src/vue.ts", "svelte-source": "src/svelte.svelte.ts" },
  format: ["esm"],
  dts: true,
  clean: true,
  external: ["svelte", "vue"],
});
// Ship compiled rune modules for both browser and SSR consumers. Framework
// runtimes stay external and resolve to the consuming app's optional peers.
const source = await readFile("dist/svelte-source.js", "utf8");
for (const generate of ["client", "server"]) {
  const { js } = compileModule(source, { filename: "svelte.svelte.js", generate });
  await writeFile(`dist/svelte-${generate}.js`, js.code);
}
await rename("dist/svelte-source.d.ts", "dist/svelte.d.ts");
await unlink("dist/svelte-source.js");
