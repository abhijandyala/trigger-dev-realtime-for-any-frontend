import { expect, it } from "vitest";
import { managedSubscription } from "../src/managedSubscription.js";

it("skips snapshot creation until an iterator attaches and stops after unsubscribe", async () => {
  let interested!: () => boolean;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let ready!: () => void;
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const subscription = managedSubscription<number>({}, async (_signal, emit, hasConsumers) => {
    interested = hasConsumers;
    expect(hasConsumers()).toBe(false);
    ready();
    await pending;
    if (hasConsumers()) await emit(1);
  });
  await started;
  const iterator = subscription[Symbol.asyncIterator]();
  expect(interested()).toBe(true);
  release();
  expect(await iterator.next()).toEqual({ done: false, value: 1 });
  subscription.unsubscribe();
  expect(interested()).toBe(false);
});
