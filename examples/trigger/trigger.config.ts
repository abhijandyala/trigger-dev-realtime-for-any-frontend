import { defineConfig } from "@trigger.dev/sdk";

export default defineConfig({
  project: process.env.TRIGGER_PROJECT_REF!,
  runtime: "node",
  dirs: ["./src/trigger"],
  maxDuration: 120,
  retries: { enabledInDev: false, default: { maxAttempts: 1 } },
});
