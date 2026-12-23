// The job queue, producer side. Claiming and running are in worker.ts.
import type { Db } from "../db/connection.js";

export type JobKind =
  | "embed_memory"
  | "embed_passages"
  | "embed_doc"
  | "capture_session"
  | "summarize_session"
  | "embed_skill"
  | "check_conflicts"
  | "review_skill"
  | "record_reference"
  | "check_files"
  | "scan_session"
  | "sort_memories";

/** Claim order: higher first. A backlog summary is queued with an explicit 5. */
export const DEFAULT_PRIORITY: Record<JobKind, number> = {
  capture_session: 30,
  summarize_session: 20,
  embed_memory: 10,
  embed_passages: 8,
  embed_doc: 10,
  embed_skill: 10,
  check_conflicts: 4,
  review_skill: 3,
  record_reference: 6,
  check_files: 5,
  // The one-time read of older sessions' stored transcripts for their skills (0017).
  scan_session: 2,
  sort_memories: 3,
};

export interface EnqueueOptions {
  runAfter?: string;
  priority?: number;
}

/**
 * Queues a job. Synchronous: call it inside the caller's writeTx so the job exists exactly when
 * the change that needs it does. Does nothing if an identical job is already queued. True when it
 * queued one.
 */
export function enqueue(
  db: Db,
  kind: JobKind,
  payload: object,
  opts: EnqueueOptions = {},
): boolean {
  const json = JSON.stringify(payload);
  const queued = db
    .prepare("select 1 from job where kind = ? and payload = ? and status = 'queued'")
    .get(kind, json);
  if (queued) return false;
  const now = new Date().toISOString();
  db.prepare(
    `insert into job (kind, payload, status, attempts, priority, run_after, created_at, updated_at)
     values (?, ?, 'queued', 0, ?, ?, ?, ?)`,
  ).run(kind, json, opts.priority ?? DEFAULT_PRIORITY[kind], opts.runAfter ?? now, now, now);
  return true;
}

/**
 * A cheap check for the kick: is any job due now, other than the kinds in `except`? A job left
 * 'running' by a worker that died (no live lease) counts too: the next worker puts it back.
 */
export function hasRunnableJobs(db: Db, except: JobKind[] = [], now: Date = new Date()): boolean {
  const marks = except.map(() => "?").join(", ");
  const nowIso = now.toISOString();
  return (
    db
      .prepare(
        `select 1 from job where
           (status = 'queued' and run_after <= ?
            or status = 'running'
               and not exists (select 1 from lease where name = 'worker' and expires_at > ?))
         ${except.length ? `and kind not in (${marks})` : ""} limit 1`,
      )
      .get(nowIso, nowIso, ...except) !== undefined
  );
}
