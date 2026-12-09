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

// Exercise the managed APIs as well as the milestone 1 raw connection.
globalThis.addEventListener("trigger-subscriptions-demo", () => {
  const subscriptions = [
    client.subscribeToRun("run_demo", { onUpdate: (run) => console.log(run.status) }),
    client.subscribeToRunsWithTag("demo", { createdAt: "1h" }),
    client.subscribeToBatch("batch_demo"),
  ];
  globalThis.addEventListener(
    "pagehide",
    () => {
      for (const subscription of subscriptions) subscription.unsubscribe();
    },
    { once: true }
  );
});

globalThis.addEventListener("trigger-streams-demo", () => {
  const stream = client.subscribeToStream<string>("run_demo", "text", {
    onPart: (part) => console.log(part),
  });
  const merged = client.subscribeToRunWithStreams("run_demo", {
    onUpdate: (update) => console.log(update.streams),
  });
  void client.triggerTask("progress", { name: "Ada" });
  void client
    .triggerAndSubscribe("progress", { name: "Ada" })
    .then(({ subscription }) => subscription.unsubscribe());
  globalThis.addEventListener(
    "pagehide",
    () => {
      stream.unsubscribe();
      merged.unsubscribe();
    },
    { once: true }
  );
});
