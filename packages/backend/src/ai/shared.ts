// What the providers share: when to try again, how an SDK error becomes an outcome, and a fetch
// that sends nothing the environment added. Every `detail` here is written by us: a provider's own
// message can quote the prompt or part of the key, so it is read to classify and never passed on.
import type { AskResult, NotReady, Usage } from "./types.js";

export const DEFAULT_TIMEOUT_MS = 120_000;

const MINUTE_MS = 60_000;
const WAIT_MS = {
  limited: 15 * MINUTE_MS,
  key_rejected: 6 * 60 * MINUTE_MS,
  no_credit: 6 * 60 * MINUTE_MS,
  offline: 5 * MINUTE_MS,
} as const;
const MAX_RETRY_AFTER_MS = 24 * 60 * MINUTE_MS;

export const notReadyAt = (why: NotReady, retryAt: Date): AskResult => ({
  kind: "not_ready",
  why,
  retryAt,
});

export const notReady = (why: keyof typeof WAIT_MS, ms: number = WAIT_MS[why]): AskResult =>
  notReadyAt(why, new Date(Date.now() + ms));

/** The wait a Retry-After header asks for (seconds or a date), at most 24 h; else 15 minutes. */
function retryAfterMs(headers: unknown): number {
  const raw = (headers as Headers | undefined)?.get?.("retry-after");
  if (!raw) return WAIT_MS.limited;
  const ms = /^\d+(\.\d+)?$/.test(raw.trim()) ? Number(raw) * 1000 : Date.parse(raw) - Date.now();
  return ms > 0 ? Math.min(ms, MAX_RETRY_AFTER_MS) : WAIT_MS.limited;
}

export interface SdkError {
  status?: unknown;
  headers?: unknown;
  type?: unknown;
  code?: unknown;
  message?: unknown;
  error?: unknown;
  cause?: unknown;
}

/** Error codes that mean the connection never opened: nothing was sent. */
const NEVER_OPENED =
  /^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ENETDOWN|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT)$/;

/** Whether the error, or what caused it, is a connection that never opened. */
function neverOpened(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== "object" || depth > 4) return false;
  const e = error as { code?: unknown; syscall?: unknown; cause?: unknown; errors?: unknown };
  // ETIMEDOUT can also end a connection that was open.
  if (typeof e.code === "string" && NEVER_OPENED.test(e.code) && e.syscall !== "read") return true;
  const inner = [e.cause, ...(Array.isArray(e.errors) ? e.errors : [])];
  return inner.some((c) => neverOpened(c, depth + 1));
}

/** A thrown SDK error as an outcome, by its HTTP status, or "offline" when nothing could be sent. */
export function fromError(name: string, thrown: unknown): AskResult {
  const e = (thrown ?? {}) as SdkError;
  const status = typeof e.status === "number" ? e.status : null;
  // `type` covers errors that arrive inside a stream, after a 200.
  if (status === 402 || e.type === "billing_error") return notReady("no_credit");
  if (
    status === 401 ||
    status === 403 ||
    e.type === "authentication_error" ||
    e.type === "permission_error"
  )
    return notReady("key_rejected");
  if (
    status === 429 ||
    status === 503 ||
    status === 529 ||
    e.type === "rate_limit_error" ||
    e.type === "overloaded_error"
  )
    return notReady("limited", retryAfterMs(e.headers));
  if (status !== null) return { kind: "failed", detail: `${name} answered with HTTP ${status}.` };
  if (neverOpened(thrown)) return notReady("offline");
  // It may have reached the company and be billed: a try that failed, not a wait.
  const kind = (thrown as object | null)?.constructor?.name ?? "";
  if (/Timeout|Abort/.test(kind))
    return { kind: "failed", detail: `${name} took too long to answer.` };
  return { kind: "failed", detail: `The call to ${name} failed.` };
}

export function parseReply(name: string, text: string, usage: Usage): AskResult {
  try {
    return { kind: "ok", reply: JSON.parse(text), usage };
  } catch {
    return { kind: "invalid", detail: `${name}'s reply was not the JSON asked for.`, usage };
  }
}

export const count = (value: unknown): number => (typeof value === "number" ? value : 0);

/** Headers a request may carry. Anything else came from the environment (custom header variables). */
const ALLOWED_HEADERS =
  /^(accept|content-type|user-agent|anthropic-version|x-stainless-.*|x-goog-api-client|idempotency-key)$/i;

/**
 * The SDKs add headers from environment variables, some of which would replace the user's key.
 * Only the headers above leave, plus the one that carries the saved key, and only for the
 * company's own address.
 */
export function guardedFetch(
  origin: string,
  auth: [string, string],
  send?: typeof fetch,
): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    if (new URL(request.url).origin !== origin) throw new Error("Unexpected address for the key.");
    for (const name of [...request.headers.keys()])
      if (!ALLOWED_HEADERS.test(name)) request.headers.delete(name);
    request.headers.set(...auth);
    // Passed again: a Request follows the signal it was made from only weakly, and Node loses the
    // abort after a garbage collection.
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    return (send ?? fetch)(request, signal ? { signal } : undefined);
  };
}

/** For tests: a recorded fetch. */
export interface ProviderOptions {
  fetch?: typeof fetch;
}
