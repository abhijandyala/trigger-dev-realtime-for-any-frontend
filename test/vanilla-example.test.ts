import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import type {
  RealtimeClient,
  SubscriptionOptions,
  TagSubscriptionOptions,
  TaskRunShape,
} from "../src/index.js";
import type { AnyTask } from "@trigger.dev/core/v3";

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("renders tag updates safely, replays streams and submits with a fresh token", async () => {
  const html = await readFile("examples/vanilla-html/index.html", "utf8");
  document.body.innerHTML = html.match(/<body>([\s\S]*)<\/body>/)![1]!;
  const script = html.match(/<script type="module">([\s\S]*)<\/script>/)![1]!;
  let tagOptions!: TagSubscriptionOptions<TaskRunShape<AnyTask>>;
  let streamOptions!: SubscriptionOptions<readonly string[]>;
  const unsubscribe = vi.fn();
  const triggerTask = vi.fn(async () => ({ id: "run_started" }));
  const subscribeToStream = vi.fn((_id, _key, options) => {
    streamOptions = options;
    return { unsubscribe };
  });
  const createRealtimeClient = vi.fn(
    () =>
      ({
        subscribeToRunsWithTag: vi.fn((_tag, options) => {
          tagOptions = options;
          return { unsubscribe };
        }),
        subscribeToStream,
        triggerTask,
      }) as unknown as RealtimeClient
  );
  vi.stubGlobal("__exampleClient", createRealtimeClient);
  const fetchToken = vi.fn(async (_url, init) => {
    const { kind } = JSON.parse(init.body);
    return Response.json({
      accessToken: kind === "read" ? "read-token" : "fresh-trigger",
      tag: "demo:session",
    });
  });
  vi.stubGlobal("fetch", fetchToken);
  // Substitute only the module import; execute the actual page script against a fake transport.
  const executable = script.replace(
    'import { createRealtimeClient } from "trigger-realtime-browser";',
    "const createRealtimeClient = globalThis.__exampleClient;"
  );
  window.eval(`void (async () => { ${executable} })()`);
  const button = document.querySelector<HTMLButtonElement>("#start")!;
  await vi.waitFor(() => expect(button.disabled).toBe(false));
  const run = {
    id: "run_1",
    taskIdentifier: "browser-progress",
    status: "EXECUTING",
    createdAt: new Date(),
    metadata: { progress: 40 },
    realtimeStreams: [],
  } as unknown as TaskRunShape<AnyTask>;
  await tagOptions.onUpdate!(run);
  expect(document.querySelector<HTMLProgressElement>("#progress")!.value).toBe(40);
  expect(document.querySelector("#runs")!.textContent).toContain("run_1");
  const llm = { ...run, id: "run_llm", taskIdentifier: "browser-llm" };
  await tagOptions.onUpdate!(llm);
  expect(subscribeToStream).not.toHaveBeenCalled();
  await tagOptions.onUpdate!({ ...llm, realtimeStreams: ["text"] });
  expect(subscribeToStream).toHaveBeenCalledWith(
    "run_llm",
    "text",
    expect.objectContaining({ startIndex: 0 })
  );
  await streamOptions.onUpdate!(["<img src=x onerror=alert(1)>", " is text"]);
  expect(document.querySelector("#text img")).toBeNull();
  expect(document.querySelector("#text")!.textContent).toContain("<img");
  button.click();
  await vi.waitFor(() => expect(triggerTask).toHaveBeenCalledOnce());
  expect(fetchToken.mock.calls[1]![1].body).toBe(
    JSON.stringify({ kind: "trigger", taskId: "browser-progress" })
  );
  expect(triggerTask).toHaveBeenCalledWith(
    "browser-progress",
    undefined,
    expect.objectContaining({ tags: ["demo:session"] })
  );
  window.dispatchEvent(new Event("pagehide"));
  expect(tagOptions.signal!.aborted).toBe(true);
  expect(streamOptions.signal!.aborted).toBe(true);
});
