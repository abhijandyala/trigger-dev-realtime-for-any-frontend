import { builtinModules } from "node:module";
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve, relative } from "node:path";
import { build } from "esbuild";

// This diagnostic externalizes builtins ONLY to enumerate the full graph.
// The acceptance check in check-browser.mjs never externalizes anything.
const entry = process.argv[2];
const builtins = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));
const nodeImports = [];
const missingArtifacts = [];
const strictBrowserErrors = [];
const input = entry
  ? { entryPoints: [resolve(entry)] }
  : {
      stdin: { contents: 'export * from "@trigger.dev/core/v3";', resolveDir: process.cwd() },
    };
try {
  await build({
    ...input,
    nodePaths: [resolve("node_modules")],
    bundle: true,
    platform: "browser",
    format: "esm",
    write: false,
    logLevel: "silent",
  });
} catch (error) {
  strictBrowserErrors.push(
    ...error.errors.map((item) => ({ text: item.text, file: item.location?.file }))
  );
}
const result = await build({
  ...input,
  nodePaths: [resolve("node_modules")],
  bundle: true,
  platform: "browser",
  format: "esm",
  write: false,
  metafile: true,
  logLevel: "silent",
  plugins: [
    {
      name: "audit-node-imports",
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, (args) => {
          if (
            entry &&
            args.path === "../vendor/superjson.mjs" &&
            !existsSync(resolve(dirname(args.importer), args.path))
          ) {
            missingArtifacts.push({
              specifier: args.path,
              importer: relative(process.cwd(), args.importer),
            });
            return { path: args.path, external: true };
          }
          if (!builtins.has(args.path) && !args.path.startsWith("node:")) return;
          nodeImports.push({
            specifier: args.path,
            importer: relative(process.cwd(), args.importer),
          });
          return { path: args.path, external: true };
        });
      },
    },
  ],
});
const packages = new Map();
const globals = [];
for (const [path, input] of Object.entries(result.metafile.inputs)) {
  const name = path.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1] ?? "upstream-source";
  const summary = packages.get(name) ?? { name, bytes: 0, modules: [] };
  summary.bytes += input.bytes;
  summary.modules.push(path);
  packages.set(name, summary);
  const text = await readFile(path, "utf8").catch(() => "");
  const references = ["process", "Buffer"].filter((global) =>
    new RegExp(`\\b${global}\\b`).test(text)
  );
  if (references.length) globals.push({ path, references });
}
const report = {
  entry: entry ?? "@trigger.dev/core/v3 (published 4.9.0)",
  note: "Diagnostic graph only. Builtins externalized to enumerate imports, not a browser-safe build. Global candidates include comments and guarded code. Bytes are source input sizes, not shipped bundle sizes.",
  strictBrowserErrors,
  missingArtifacts,
  nodeImports: nodeImports.sort(
    (a, b) => a.specifier.localeCompare(b.specifier) || a.importer.localeCompare(b.importer)
  ),
  packages: [...packages.values()].sort((a, b) => b.bytes - a.bytes),
  globalCandidates: globals,
};
const destination = entry ? "docs/core-source-audit.json" : "docs/core-published-audit.json";
await writeFile(destination, JSON.stringify(report, null, 2) + "\n");
console.log(
  `Wrote ${destination}: ${result.metafile ? Object.keys(result.metafile.inputs).length : 0} modules, ${nodeImports.length} builtin import edges`
);
