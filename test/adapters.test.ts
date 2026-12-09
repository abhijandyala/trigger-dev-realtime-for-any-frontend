import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, cleanup } from "@testing-library/svelte";
import { mount } from "@vue/test-utils";
import { defineComponent, h, reactive } from "vue";
import {
  useRealtimeRun,
  useRealtimeRunsWithTag,
  useRealtimeStream,
  useTaskTrigger,
} from "trigger-realtime-browser/vue";
import Provider from "./fixtures/adapters/Provider.svelte";

type Mode = "run" | "tag" | "stream";
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  cleanup();
  for (const dispose of cleanups.splice(0).reverse()) await dispose();
});

async function serve({ complete = false, reject = false, trigger = false } = {}) {
  const requests: { url: URL; token: string | undefined }[] = [];
  const submissions: ServerResponse[] = [];
  let open = 0,
    closed = 0;
  function hold(response: ServerResponse) {
    open++;
    response.on("close", () => {
      open--;
      closed++;
    });
  }
  const server = createServer((request, response) => {
    const url = new URL(request.url!, "http://localhost");
    requests.push({ url, token: request.headers.authorization });
    if (reject) {
      response.writeHead(401).end();
      return;
    }
    if (request.method === "POST") {
      submissions.push(response);
      if (trigger) {
        hold(response);
        return;
      }
      response.writeHead(200, { "content-type": "application/json" }).end('{"id":"run_new"}');
      return;
    }
    if (url.pathname.includes("/streams/")) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write('id: 0\ndata: "before"\n\nid: 1\ndata: "after"\n\n');
      hold(response);
      return;
    }
    const offset = url.searchParams.get("offset");
    if (offset !== "-1" && offset !== "0_0") {
      hold(response);
      return;
    }
    const first = offset === "-1";
    const runId =
      url.pathname.split("/").at(-1) === "runs"
        ? "run_1"
        : decodeURIComponent(url.pathname.split("/").at(-1)!);
    const value = first
      ? {
          friendlyId: runId,
          id: "internal_1",
          taskIdentifier: "progress",
          status: "EXECUTING",
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:01Z",
          metadata: '{"progress":10}',
          metadataType: "application/json",
        }
      : {
          metadata: '{"progress":20}',
          ...(complete
            ? { status: "COMPLETED_SUCCESSFULLY", completedAt: "2026-01-01T00:01:00Z" }
            : {}),
        };
    const changes: unknown[] = [
      { key: "1", headers: { operation: first ? "insert" : "update" }, value },
    ];
    if (first && url.searchParams.has("tags"))
      changes.push({
        key: "2",
        headers: { operation: "insert" },
        value: { ...value, id: "internal_2", friendlyId: "run_2" },
      });
    response
      .writeHead(200, {
        "content-type": "application/json",
        "electric-handle": "shape_1",
        "electric-schema": "{}",
        "electric-cursor": "cursor_1",
        "electric-offset": first ? "0_0" : "0_1",
        "electric-up-to-date": "true",
      })
      .end(JSON.stringify([...changes, { headers: { control: "up-to-date" } }]));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      })
  );
  return {
    baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    submissions,
    get open() {
      return open;
    },
    get closed() {
      return closed;
    },
  };
}

function component(
  framework: "svelte" | "vue",
  mode: Mode,
  baseURL: string,
  id: string | undefined = "run_1"
) {
  const props: { mode: Mode; baseURL: string; id: string | undefined; accessToken: string } = {
    mode,
    baseURL,
    id,
    accessToken: "public_test",
  };
  if (framework === "svelte") {
    const view = render(Provider, { props });
    return {
      state: () => JSON.parse(view.container.querySelector("output")!.textContent!),
      update: (next: Partial<typeof props>) => view.rerender(next),
      unmount: () => view.unmount(),
    };
  }
  const input = reactive(props);
  const wrapper = mount(
    defineComponent({
      setup() {
        const auth = () => ({ accessToken: input.accessToken, baseURL: input.baseURL });
        const state =
          mode === "run"
            ? useRealtimeRun(() => input.id, auth)
            : mode === "tag"
              ? useRealtimeRunsWithTag(() => input.id, auth, { createdAt: "1h" })
              : useRealtimeStream<string>(() => input.id, "text", auth, { startIndex: 0 });
        return () =>
          h(
            "output",
            JSON.stringify({
              data: state.data.value,
              error: state.error.value,
              isLoading: state.isLoading.value,
              isComplete: state.isComplete.value,
            })
          );
      },
    })
  );
  cleanups.push(() => wrapper.unmount());
  return {
    state: () => JSON.parse(wrapper.text()),
    update: async (next: Partial<typeof props>) => {
      Object.assign(input, next);
    },
    unmount: () => wrapper.unmount(),
  };
}

for (const framework of ["svelte", "vue"] as const)
  describe(framework, () => {
    it.each(["run", "tag", "stream"] as const)(
      "updates %s state and closes the live request on unmount",
      async (mode) => {
        const server = await serve();
        const view = component(framework, mode, server.baseURL);
        await vi.waitFor(() => {
          const data = view.state().data;
          if (mode === "stream") expect(data).toEqual(["before", "after"]);
          else if (mode === "tag") {
            expect(data).toHaveLength(2);
            expect(data[0].metadata.progress).toBe(20);
          } else expect(data.metadata.progress).toBe(20);
          expect(view.state().isLoading).toBe(false);
          expect(server.open).toBe(1);
        });
        if (mode === "tag")
          expect(server.requests[0]!.url.searchParams.get("createdAt")).toBe("1h");
        await view.unmount();
        await vi.waitFor(() => expect(server.open).toBe(0));
        expect(server.closed).toBe(1);
      }
    );

    it("resubscribes on run ID and auth changes, resetting old state", async () => {
      const server = await serve();
      const view = component(framework, "run", server.baseURL);
      await vi.waitFor(() => expect(server.open).toBe(1));
      await view.update({ id: "run_changed", accessToken: "replacement" });
      await vi.waitFor(() => {
        expect(view.state().data.id).toBe("run_changed");
        expect(server.closed).toBe(1);
        expect(server.open).toBe(1);
      });
      expect(
        server.requests
          .filter(({ url }) => url.pathname.endsWith("run_changed"))
          .every(({ token }) => token === "Bearer replacement")
      ).toBe(true);
      await view.update({ id: undefined });
      await vi.waitFor(() => {
        expect(server.open).toBe(0);
        expect(view.state().data).toBeUndefined();
        expect(view.state().isLoading).toBe(false);
      });
    });

    it.each(["tag", "stream"] as const)(
      "replaces the %s subscription when auth changes",
      async (mode) => {
        const server = await serve();
        const view = component(framework, mode, server.baseURL);
        await vi.waitFor(() => expect(server.open).toBe(1));
        await view.update({ id: "replacement", accessToken: "new_token" });
        await vi.waitFor(() => {
          expect(server.closed).toBe(1);
          expect(server.open).toBe(1);
          expect(view.state().data).toHaveLength(2);
        });
        const replacement = server.requests.filter(({ token }) => token === "Bearer new_token");
        expect(replacement.length).toBeGreaterThan(0);
        if (mode === "tag")
          expect(replacement[0]!.url.searchParams.get("tags")).toBe("replacement");
        else expect(replacement[0]!.url.pathname).toContain("/replacement/text");
      }
    );

    it("exposes completion and terminal errors", async () => {
      const server = await serve({ complete: true });
      const view = component(framework, "run", server.baseURL);
      await vi.waitFor(() => expect(view.state().isComplete).toBe(true));
      expect(view.state().data.status).toBe("COMPLETED");
      expect(view.state().isLoading).toBe(false);
      const rejected = await serve({ reject: true });
      await view.update({ baseURL: rejected.baseURL });
      await vi.waitFor(() => expect(view.state().error.status).toBe(401));
      expect(view.state().isLoading).toBe(false);
      expect(view.state().isComplete).toBe(false);
    });
  });

it("Vue submits a task and exposes its handle", async () => {
  const server = await serve();
  let task!: ReturnType<typeof useTaskTrigger>;
  const wrapper = mount(
    defineComponent({
      setup() {
        task = useTaskTrigger("progress", {
          accessToken: "trigger_token",
          baseURL: server.baseURL,
        });
        return () => h("output", task.handle.value?.id);
      },
    })
  );
  cleanups.push(() => wrapper.unmount());
  const promise = task.submit({ name: "Ada" });
  expect(task.isLoading.value).toBe(true);
  expect(await promise).toMatchObject({ id: "run_new" });
  expect(wrapper.text()).toBe("run_new");
  expect(task.isLoading.value).toBe(false);
  expect(server.requests[0]!.token).toBe("Bearer trigger_token");
});

it("Vue aborts pending submissions on unmount and rejects submissions after disposal", async () => {
  const server = await serve({ trigger: true });
  let task!: ReturnType<typeof useTaskTrigger>;
  const wrapper = mount(
    defineComponent({
      setup() {
        task = useTaskTrigger("progress", {
          accessToken: "trigger_token",
          baseURL: server.baseURL,
        });
        return () => h("div");
      },
    })
  );
  const pending = task.submit({});
  const rejected = expect(pending).rejects.toThrow();
  await vi.waitFor(() => expect(server.open).toBe(1));
  wrapper.unmount();
  await rejected;
  await vi.waitFor(() => expect(server.open).toBe(0));
  await expect(task.submit({})).rejects.toThrow("disposed");
});

it("Vue keeps the latest submission visible when responses arrive out of order", async () => {
  const server = await serve({ trigger: true });
  let task!: ReturnType<typeof useTaskTrigger>;
  const wrapper = mount(
    defineComponent({
      setup() {
        task = useTaskTrigger("progress", {
          accessToken: "trigger_token",
          baseURL: server.baseURL,
        });
        return () => h("div");
      },
    })
  );
  cleanups.push(() => wrapper.unmount());
  const first = task.submit({ name: "first" });
  await vi.waitFor(() => expect(server.submissions).toHaveLength(1));
  const second = task.submit({ name: "second" });
  await vi.waitFor(() => expect(server.submissions).toHaveLength(2));
  server.submissions[1]!.writeHead(200, { "content-type": "application/json" }).end(
    '{"id":"run_second"}'
  );
  await second;
  expect(task.handle.value?.id).toBe("run_second");
  server.submissions[0]!.writeHead(200, { "content-type": "application/json" }).end(
    '{"id":"run_first"}'
  );
  expect(await first).toMatchObject({ id: "run_first" });
  expect(task.handle.value?.id).toBe("run_second");
  expect(task.isLoading.value).toBe(false);
});

it("Vue reports submission errors and honors the caller's abort signal", async () => {
  const server = await serve({ reject: true });
  const auth = reactive({ accessToken: "trigger_token", baseURL: server.baseURL });
  let task!: ReturnType<typeof useTaskTrigger>;
  const wrapper = mount(
    defineComponent({
      setup() {
        task = useTaskTrigger("progress", () => auth);
        return () => h("div");
      },
    })
  );
  cleanups.push(() => wrapper.unmount());
  await expect(task.submit({})).rejects.toMatchObject({ status: 401 });
  expect(task.error.value).toMatchObject({ status: 401 });
  expect(task.isLoading.value).toBe(false);
  const waiting = await serve({ trigger: true });
  auth.baseURL = waiting.baseURL;
  const controller = new AbortController();
  const pending = task.submit({}, { signal: controller.signal });
  const rejected = expect(pending).rejects.toThrow();
  await vi.waitFor(() => expect(waiting.open).toBe(1));
  controller.abort();
  await rejected;
  expect(task.isLoading.value).toBe(false);
  await vi.waitFor(() => expect(waiting.open).toBe(0));
});
