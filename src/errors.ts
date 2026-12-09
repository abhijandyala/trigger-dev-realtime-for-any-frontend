/** Matches core's structural isTriggerRealtimeAuthError contract. */
export class RealtimeApiError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Trigger.dev realtime request failed (${status})`);
    this.name = "TriggerApiError";
    this.status = status;
  }
}
