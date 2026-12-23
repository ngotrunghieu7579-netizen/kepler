import type { AskResult } from "./types.js";

/**
 * What a job answers when a call brought nothing back: wait until the AI is usable again, or throw,
 * which the worker counts as one of the job's five tries. The message never quotes a reply.
 */
export function waitOrThrow(result: Exclude<AskResult, { kind: "ok" }>): { waitUntil: Date } {
  if (result.kind === "not_ready") return { waitUntil: result.retryAt };
  throw new Error(`AI call ${result.kind}: ${result.detail}`);
}
