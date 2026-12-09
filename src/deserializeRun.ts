import type { AnyTask, RunStatus, TaskRunShape } from "@trigger.dev/core/v3";
import SuperJSON from "superjson";
import type { SubscriptionFetch } from "./subscription.js";

const packetSerializer = new SuperJSON();

// Match core's custom binary serializer using a browser-native representation.
packetSerializer.registerCustom<Uint8Array, number[]>(
  {
    isApplicable: (value): value is Uint8Array => value instanceof Uint8Array,
    serialize: (value) => [...value],
    deserialize: (value) => new Uint8Array(value),
  },
  "buffer"
);

const statuses: Record<string, RunStatus> = {
  DELAYED: "DELAYED",
  WAITING_FOR_DEPLOY: "PENDING_VERSION",
  PENDING_VERSION: "PENDING_VERSION",
  PENDING: "QUEUED",
  PAUSED: "WAITING",
  WAITING_TO_RESUME: "WAITING",
  DEQUEUED: "DEQUEUED",
  RETRYING_AFTER_FAILURE: "EXECUTING",
  EXECUTING: "EXECUTING",
  CANCELED: "CANCELED",
  COMPLETED_SUCCESSFULLY: "COMPLETED",
  SYSTEM_FAILURE: "SYSTEM_FAILURE",
  CRASHED: "CRASHED",
  INTERRUPTED: "FAILED",
  COMPLETED_WITH_ERRORS: "FAILED",
  EXPIRED: "EXPIRED",
  TIMED_OUT: "TIMED_OUT",
};

function date(value: unknown): Date | undefined {
  if (value == null) return undefined;
  const result = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(result.getTime())) throw new Error("Invalid date in realtime run");
  return result;
}

export async function deserializeRun<TTask extends AnyTask>(
  row: Record<string, unknown>,
  request: SubscriptionFetch,
  feedURL: string,
  signal: AbortSignal
): Promise<TaskRunShape<TTask>> {
  for (const key of ["friendlyId", "taskIdentifier", "status"]) {
    if (typeof row[key] !== "string") throw new Error(`Missing ${key} in realtime run`);
  }
  const createdAt = date(row.createdAt);
  const updatedAt = date(row.updatedAt);
  if (!createdAt || !updatedAt) throw new Error("Missing dates in realtime run");

  async function packet(field: "payload" | "output" | "metadata"): Promise<unknown> {
    let data = row[field];
    let type = row[`${field}Type`];
    if (!data || !type) return undefined;
    if (typeof data !== "string") throw new Error(`Invalid ${field} packet`);
    if (type === "application/store") {
      if (field === "metadata") throw new Error("Stored metadata is not supported by Trigger.dev");
      // Resolve via the run-scoped endpoint. Never attach public tokens to storage URLs.
      const base = feedURL.slice(0, feedURL.lastIndexOf("/realtime/v1/"));
      let response = await request(
        `${base}/api/v1/runs/${encodeURIComponent(String(row.friendlyId))}/packets/${field}`,
        signal
      );
      if (response.status === 404) {
        await response.body?.cancel();
        response = await request(`${base}/api/v1/packets/${encodeURIComponent(data)}`, signal);
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Unable to resolve ${field} packet (${response.status})`);
      }
      const { presignedUrl } = (await response.json()) as { presignedUrl: string };
      const stored = await fetch(presignedUrl, { signal });
      if (!stored.ok) {
        await stored.body?.cancel();
        throw new Error(`Unable to download ${field} packet (${stored.status})`);
      }
      data = await stored.text();
      type = stored.headers.get("content-type")?.split(";")[0] ?? "application/json";
    }
    if (type === "application/json") return JSON.parse(String(data));
    if (type === "application/super+json") return packetSerializer.parse(String(data));
    return data;
  }
  const [payload, output, metadata] = await Promise.all([
    packet("payload"),
    packet("output"),
    packet("metadata"),
  ]);
  const status = statuses[String(row.status)] ?? "QUEUED";
  const isFailed = ["FAILED", "CRASHED", "SYSTEM_FAILURE", "EXPIRED", "TIMED_OUT"].includes(status);
  const error = row.error as {
    type?: string;
    name?: string;
    message?: string;
    stackTrace?: string;
    raw?: string;
    code?: string;
  } | null;
  return {
    id: row.friendlyId,
    taskIdentifier: row.taskIdentifier,
    payload,
    output,
    metadata,
    createdAt,
    updatedAt,
    status,
    durationMs: row.usageDurationMs ?? 0,
    costInCents: row.costInCents ?? 0,
    baseCostInCents: row.baseCostInCents ?? 0,
    tags: row.runTags ?? [],
    idempotencyKey: row.idempotencyKey ?? undefined,
    expiredAt: date(row.expiredAt),
    finishedAt: date(row.completedAt),
    startedAt: date(row.startedAt),
    delayedUntil: date(row.delayUntil),
    queuedAt: date(row.queuedAt),
    isTest: row.isTest ?? false,
    realtimeStreams: row.realtimeStreams ?? [],
    error: error
      ? error.type === "BUILT_IN_ERROR"
        ? { name: error.name, message: error.message, stackTrace: error.stackTrace }
        : {
            message:
              error.type === "INTERNAL_ERROR"
                ? `trigger.dev internal error (${error.code})`
                : error.raw,
          }
      : undefined,
    isQueued: ["QUEUED", "PENDING_VERSION", "DELAYED"].includes(status),
    isExecuting: ["DEQUEUED", "EXECUTING"].includes(status),
    isWaiting: status === "WAITING",
    isCompleted: status === "COMPLETED" || isFailed,
    isFailed,
    isSuccess: status === "COMPLETED",
    isCancelled: status === "CANCELED",
  } as TaskRunShape<TTask>;
}
