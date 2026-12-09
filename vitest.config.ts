import { defineConfig } from "vitest/config";
import { svelte } from "@sveltejs/vite-plugin-svelte";

export default defineConfig({
  plugins: [svelte()],
  test: {
    projects: [
      {
        test: {
          name: "core",
          include: ["test/*.test.ts"],
          exclude: ["test/adapters.test.ts", "test/vanilla-example.test.ts"],
          environment: "node",
        },
      },
      {
        extends: true,
        resolve: { conditions: ["browser"] },
        test: {
          name: "adapters",
          include: ["test/adapters.test.ts", "test/vanilla-example.test.ts"],
          environment: "jsdom",
        },
      },
    ],
  },
});
