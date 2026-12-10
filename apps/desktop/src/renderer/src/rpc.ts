// Talks to the back-end host over the MessagePort that main hands over at start-up.
// Types come from @kepler/backend as types only: no back-end code is loaded here.
import type {
  Change,
  HostApi,
  HostMessage,
  HostMethod,
  HostRequest,
} from "@kepler/backend/protocol";

export type HostResult<M extends HostMethod> = Awaited<ReturnType<HostApi[M]>>;
export type HostParams<M extends HostMethod> = Parameters<HostApi[M]>[0];

/** A call the host answered with an error. `code` and `details` come from the back end's KeplerError, if it was one. */
export class RpcError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "RpcError";
  }
}

export interface RpcClient {
  /** Uses a new port. Calls still waiting on the old one are rejected. */
  attach(port: MessagePort): void;
  call<M extends HostMethod>(method: M, params: HostParams<M>): Promise<HostResult<M>>;
  /** Called with every batch of changes from any process. Returns an unsubscribe function. */
  onChanges(listener: (changes: Change[]) => void): () => void;
  /**
   * Called when a new port replaces one already in use (the back end restarted). Changes made
   * meanwhile were never pushed. Not called for the first port. Returns an unsubscribe function.
   */
  onReconnect(listener: () => void): () => void;
}

export interface RpcOptions {
  /** A call the host hasn't answered by then is rejected, so the screen can say so. */
  timeoutMs?: number;
  /** The same for LONG_CALLS. */
  longTimeoutMs?: number;
}

/**
 * Calls that copy or rewrite the whole store and can take minutes on a big one, plus a connect
 * (it runs `claude mcp`, up to a minute each) and a scan (it reads every Claude Code transcript).
 * They get LONG_CALL_TIMEOUT_MS instead of 10 s, and when even that runs out they are not
 * reported as failed (they may still be running in the host): see isStillRunning.
 */
const LONG_CALLS: ReadonlySet<HostMethod> = new Set<HostMethod>([
  "restoreBackup",
  "backupNow",
  "exportEverything",
  "importBacklog",
  "applyConnection",
  "scanNow",
  "downloadModel",
]);

/** How long a LONG_CALLS call may take: 10 minutes. */
export const LONG_CALL_TIMEOUT_MS = 10 * 60_000;

/** A long call the host hasn't answered within its limit. It may still be running; it didn't fail. */
export function isStillRunning(error: unknown): boolean {
  return error instanceof RpcError && error.code === "still_running";
}

interface Waiting {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function createRpcClient({
  timeoutMs = 10_000,
  longTimeoutMs = LONG_CALL_TIMEOUT_MS,
}: RpcOptions = {}): RpcClient {
  let port: MessagePort | null = null;
  let nextId = 1;
  const waiting = new Map<number, Waiting>();
  const queued: HostRequest[] = [];
  const listeners = new Set<(changes: Change[]) => void>();
  const reconnectListeners = new Set<() => void>();

  function settle(id: number): Waiting | undefined {
    const call = waiting.get(id);
    if (!call) return undefined;
    waiting.delete(id);
    clearTimeout(call.timer);
    return call;
  }

  function receive(message: HostMessage): void {
    if ("event" in message) {
      for (const listener of listeners) listener(message.changes);
      return;
    }
    const call = settle(message.id);
    if (!call) return;
    if (message.ok) call.resolve(message.result);
    else call.reject(new RpcError(message.error, message.code, message.details));
  }

  return {
    attach(newPort) {
      // Requests already sent on the old port will never be answered.
      const sent = [...waiting.keys()].filter((id) => !queued.some((q) => q.id === id));
      for (const id of sent) {
        settle(id)?.reject(new Error("Kepler's back end reconnected; try again."));
      }
      const reconnected = port !== null;
      port = newPort;
      port.onmessage = (e: MessageEvent<HostMessage>) => receive(e.data);
      for (const request of queued.splice(0)) port.postMessage(request);
      if (reconnected) for (const listener of reconnectListeners) listener();
    },
    call(method, params) {
      const request = { id: nextId++, method, params } as HostRequest;
      const long = LONG_CALLS.has(method);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => {
            settle(request.id);
            const index = queued.indexOf(request);
            if (index >= 0) queued.splice(index, 1);
            reject(
              long
                ? new RpcError(
                    "Kepler's back end hasn't answered yet. It may still be working.",
                    "still_running",
                  )
                : new Error("Kepler's back end didn't answer. It may be restarting."),
            );
          },
          long ? longTimeoutMs : timeoutMs,
        );
        waiting.set(request.id, { resolve: resolve as (v: unknown) => void, reject, timer });
        if (port) port.postMessage(request);
        else queued.push(request);
      });
    },
    onChanges(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onReconnect(listener) {
      reconnectListeners.add(listener);
      return () => reconnectListeners.delete(listener);
    },
  };
}
