import type { Task } from "@trigger.dev/core/v3";

// Mirrors the type exported by an SDK task module, without a server runtime import.
export declare const progressTask: Task<"progress", { name: string }, { ok: boolean }>;
