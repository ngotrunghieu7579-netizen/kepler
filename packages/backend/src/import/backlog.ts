// What `kepler import` and the app's Import history section share: copying every transcript,
// finding the sessions from the last 30 days that still need a summary, and queueing them.
// Neutral on purpose: the CLI and the app-only operations both import this, and neither imports the other.
import { resolve } from "node:path";
import { captureHandler } from "../capture/capture.js";
import { sweep } from "../capture/sweep.js";
import { getMeta, setMetaIfMissing } from "../db/meta.js";
import { type Store, writeTx } from "../db/open.js";
import { enqueue } from "../jobs/queue.js";
import { drain } from "../jobs/worker.js";

const DAY_MS = 86_400_000;
export const WINDOW_DAYS = 30;
const BACKLOG_PRIORITY = 5;

export const AUTO_SUMMARIZE_KEY = "auto_summarize_since";

/**
 * Sessions that are finished, have a transcript copy and no summary, were last active in the
 * 30 days before `now` but before `since`, and have no summary job queued or running.
 */
export function backlogCandidates(store: Store, now: Date, since: string): string[] {
  const sinceMs = Date.parse(since);
  const cutoffMs = now.getTime() - WINDOW_DAYS * DAY_MS;
  const rows = store.db
    .prepare(
      `select id, last_activity_at from session
       where summary_memory_id is null and ended_at is not null and transcript_path is not null
         and last_activity_at is not null
         and archived = 0 and transcript_bytes > summarized_bytes
         and not exists (select 1 from session_parent where id = session.id)
         and not exists (select 1 from session_model where id = session.id and delegated = 1)
         and not exists (
           select 1 from job j
           where j.kind = 'summarize_session' and j.status in ('queued', 'running')
             and json_extract(j.payload, '$.sessionId') = session.id)
       order by last_activity_at desc`,
    )
    .all() as { id: string; last_activity_at: string }[];
  return rows
    .filter((r) => {
      const at = Date.parse(r.last_activity_at);
      return Number.isFinite(at) && at >= cutoffMs && at < sinceMs;
    })
    .map((r) => r.id);
}

/**
 * From now on, new sessions are summarized on their own: this records the moment (only the first
 * time) and returns it. Sessions from before it are the backlog, which an import handles.
 */
export function markAutoSummarizeSince(store: Store, now: Date): string {
  writeTx(store, () => setMetaIfMissing(store.db, AUTO_SUMMARIZE_KEY, now.toISOString()));
  return getMeta(store.db, AUTO_SUMMARIZE_KEY) as string;
}

/** The sessions an import would offer to summarize, without recording anything. */
export function pendingBacklog(store: Store, now: Date): string[] {
  const since = getMeta(store.db, AUTO_SUMMARIZE_KEY) ?? now.toISOString();
  return backlogCandidates(store, now, since);
}

export interface ScanOptions {
  now?: Date;
  /** Where Claude Code keeps its transcripts. Default: `<claude home>/projects`. */
  projectsDir?: string;
}

/**
 * Finds every Claude Code transcript that is new or has grown and copies it into Kepler (a capture
 * costs nothing: only capture jobs run here, never a summary). `waiting` counts copies left undone
 * because another Kepler worker was busy or a file could not be read.
 */
export async function copyTranscripts(
  store: Store,
  options: ScanOptions = {},
): Promise<{ copied: number; waiting: number }> {
  const now = options.now ?? new Date();
  const projectsDir = options.projectsDir ? resolve(options.projectsDir) : undefined;
  const scan = { now, ...(projectsDir ? { projectsDir } : {}) };
  sweep(store, scan);
  const result = await drain({
    store,
    handlers: { capture_session: captureHandler(scan) },
  });
  const waiting = (
    store.db
      .prepare("select count(*) as n from job where kind = 'capture_session' and status = 'queued'")
      .get() as { n: number }
  ).n;
  return { copied: result.done, waiting };
}

/** Queues a backlog summary for each session, in one transaction. */
export function queueBacklog(store: Store, sessionIds: string[]): void {
  writeTx(store, () => {
    for (const sessionId of sessionIds) {
      enqueue(
        store.db,
        "summarize_session",
        { sessionId, backlog: true },
        { priority: BACKLOG_PRIORITY },
      );
    }
  });
}
