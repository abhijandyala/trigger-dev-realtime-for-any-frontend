import { build } from "esbuild";
import { describe, expect, it } from "vitest";
import { assertBrowserSafe } from "../scripts/browser-safety.mjs";

describe("browser acceptance guard", () => {
  it.each([
    "process.env.TOKEN",
    "Buffer.from('test')",
    "globalThis.process",
    "globalThis['Buffer']",
    'import("node:fs")',
    'export { readFile } from "node:fs"',
  ])("rejects surviving reference: %s", (code) => {
    expect(() => assertBrowserSafe(code)).toThrow("Browser-unsafe");
  });

  it("ignores comments and ordinary strings", () => {
    expect(() => assertBrowserSafe('// process Buffer\nconsole.log("process");')).not.toThrow();
  });

  it.each(["node:fs", "fs", "node:http2"])(
    "fails to bundle builtin %s without polyfills",
    async (specifier) => {
      await expect(
        build({
          stdin: { contents: `import * as builtin from '${specifier}'; console.log(builtin);` },
          bundle: true,
          platform: "browser",
          write: false,
          logLevel: "silent",
        })
      ).rejects.toThrow("Could not resolve");
    }
  );
});
