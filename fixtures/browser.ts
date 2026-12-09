// Import the package export, so CI checks what consumers actually receive.
import { createRealtimeClient } from "trigger-realtime-browser";

const client = createRealtimeClient({
  accessToken: "public-token-from-your-server",
  refreshAccessToken: async () => {
    const response = await fetch("/api/trigger-token", { method: "POST" });
    if (!response.ok) throw new Error("Unable to refresh token");
    const { accessToken } = (await response.json()) as { accessToken: string };
    return accessToken;
  },
});

// Keep the real request path reachable for the bundle guard.
globalThis.addEventListener("trigger-demo", () => {
  void client.openRunConnection("run_demo").then((response) => response.body?.cancel());
});
