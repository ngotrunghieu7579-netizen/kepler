// Two switches in `meta` that decide whether summaries may run: the user's pause, and the
// "Claude is not ready" mark the summarizer sets when `claude` is missing, signed out or limited.
// The worker, the kick, the summarizer and the app's status all read them here.
import type { NotReady } from "../ai/types.js";
import type { Db } from "../db/connection.js";
import { clearMeta, getMeta, setMeta } from "../db/meta.js";

const PAUSED_KEY = "summaries_paused";
const NOT_READY_KEY = "claude_not_ready_until";
const NOT_READY_WHY_KEY = "ai_not_ready_why";

export function summariesPaused(db: Db): boolean {
  return getMeta(db, PAUSED_KEY) === "1";
}

/** Call inside the caller's writeTx. */
export function writeSummariesPaused(db: Db, paused: boolean): void {
  if (paused) setMeta(db, PAUSED_KEY, "1");
  else clearMeta(db, PAUSED_KEY);
}

/** When `claude` is expected to be usable again, or null when it is (or nothing has said otherwise). */
export function claudeNotReadyUntil(db: Db, now: Date = new Date()): Date | null {
  const raw = getMeta(db, NOT_READY_KEY);
  const until = raw ? Date.parse(raw) : Number.NaN;
  return Number.isNaN(until) || until <= now.getTime() ? null : new Date(until);
}

/** The chosen AI (Claude Code or a key) can't be used until `until`. Call inside the caller's writeTx. */
export function markNotReady(db: Db, until: Date, why: NotReady): void {
  markClaudeNotReady(db, until);
  setMeta(db, NOT_READY_WHY_KEY, why);
}

/** Why the AI is not ready, for Settings; null when it is ready. */
export function notReadyWhy(db: Db, now: Date = new Date()): { why: NotReady; until: Date } | null {
  const until = claudeNotReadyUntil(db, now);
  const why = getMeta(db, NOT_READY_WHY_KEY) as NotReady | undefined;
  return until ? { why: why ?? "limited", until } : null;
}

/** The summarizer found `claude` not ready until `until`. Call inside the caller's writeTx. */
export function markClaudeNotReady(db: Db, until: Date): void {
  setMeta(db, NOT_READY_KEY, until.toISOString());
}

/** A run got past the not-ready check, or the user asked to try again. Call inside the caller's writeTx. */
export function clearClaudeNotReady(db: Db): void {
  clearMeta(db, NOT_READY_KEY);
  clearMeta(db, NOT_READY_WHY_KEY);
}

/** A sorting run this close is gathering saves into one call, not waiting for the AI. */
const SORT_GATHER_MS = 10 * 60_000;

/**
 * A setting that can end a wait changed: forget that the AI was not ready, and make the waiting AI
 * jobs that never failed due now. Call inside the caller's writeTx.
 */
export function releaseAiWait(db: Db, now: Date = new Date()): void {
  db.prepare(
    `update job set run_after = ?, updated_at = ?
     where status = 'queued' and attempts = 0
       and (kind in ('summarize_session', 'check_conflicts', 'review_skill') and run_after > ?
         or kind = 'sort_memories' and run_after > ?)`,
  ).run(
    now.toISOString(),
    now.toISOString(),
    now.toISOString(),
    new Date(now.getTime() + SORT_GATHER_MS).toISOString(),
  );
  clearClaudeNotReady(db);
}

/** Is a worker running jobs right now (it holds an unexpired lease)? */
export function workerAlive(db: Db, now: Date = new Date()): boolean {
  return (
    db
      .prepare("select 1 from lease where name = 'worker' and expires_at > ?")
      .get(now.toISOString()) !== undefined
  );
}

/**
 * The process id of the worker that holds an unexpired lease, or null. The holder is
 * `<pid>-<uuid>` (worker.ts); an expired lease names a process that may be gone, or whose id has
 * been reused, so it gives null.
 */
export function liveWorkerPid(db: Db, now: Date = new Date()): number | null {
  const row = db
    .prepare("select holder from lease where name = 'worker' and expires_at > ?")
    .get(now.toISOString()) as { holder?: unknown } | undefined;
  const m = typeof row?.holder === "string" ? /^(\d+)-/.exec(row.holder) : null;
  const pid = m ? Number(m[1]) : Number.NaN;
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}
