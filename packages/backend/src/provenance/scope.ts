// The per-call provenance scope. registerTools runs each MCP op inside runInCallScope, so the
// session the call came from reaches writeVersion without any op signature changing. Outside a
// scope (the app host, the worker) there is no session: the user's own edits stay unattributed.
// Only node:async_hooks and types here: db/memory-rows.ts imports this on the session-start hot path.
import { AsyncLocalStorage } from "node:async_hooks";
import type { Attribution } from "../types.js";

/** Who contributed a memory version: the session, how Kepler knows it, and the MCP call. */
export interface VersionProvenance {
  sessionId: string | null;
  attribution: Attribution | null;
  /** The call's `_meta["claudecode/toolUseId"]`. Always taken from the call scope when left out. */
  toolUseId?: string | null;
}

export interface CallScope {
  /** The session the server's resolver found for this call, or null. */
  automaticSession: string | null;
  /** The call's `_meta["claudecode/toolUseId"]`, or null. */
  toolUseId: string | null;
  /** Whether this connection may read a local path for that project (its grants). */
  localAccess: (projectId: string | null, path: string) => boolean;
  /** Resolved from this connection, never from tool input. Absent means no handoffs. */
  handoffAccess?: (projectId: string | null) => boolean;
}

interface Frame {
  scope: CallScope;
  provenance?: VersionProvenance;
}

const storage = new AsyncLocalStorage<Frame>();

const OUTSIDE: CallScope = { automaticSession: null, toolUseId: null, localAccess: () => true };

/** Runs fn with this scope; async work started inside keeps it across awaits. */
export function runInCallScope<T>(scope: CallScope, fn: () => T): T {
  return storage.run({ scope }, fn);
}

/** The current call's scope. Outside any (the app host): no session, every local path readable. */
export function callScope(): CallScope {
  return storage.getStore()?.scope ?? OUTSIDE;
}

/** Runs fn so the versions it writes carry this provenance instead of the automatic session. */
export function withVersionProvenance<T>(p: VersionProvenance, fn: () => T): T {
  return storage.run({ scope: callScope(), provenance: p }, fn);
}

/** What writeVersion stamps: the innermost withVersionProvenance value, else the automatic session. */
export function versionProvenance(): Required<VersionProvenance> {
  const frame = storage.getStore();
  const scope = frame?.scope ?? OUTSIDE;
  const p = frame?.provenance;
  if (p)
    return {
      sessionId: p.sessionId,
      attribution: p.attribution,
      toolUseId: "toolUseId" in p ? (p.toolUseId ?? null) : scope.toolUseId,
    };
  const sessionId = scope.automaticSession;
  return { sessionId, attribution: sessionId ? "automatic" : null, toolUseId: scope.toolUseId };
}
