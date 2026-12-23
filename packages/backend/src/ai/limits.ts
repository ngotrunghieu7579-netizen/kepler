// Whether an AI job may run now. The worker, the kick and ask() all read this, so a job that can't
// run never starts a worker (the host kicks every 2 s) and is never claimed just to find that out.
import { readConfig } from "../config.js";
import type { Db } from "../db/connection.js";
import type { Store } from "../db/open.js";
import { sortingOn, upkeepOn } from "../db/reviews.js";
import type { JobKind } from "../jobs/queue.js";
import { claudeNotReadyUntil, summariesPaused } from "../jobs/state.js";

/** Midnight at the start of `now`'s local day, plus `days`. */
export function localDay(now: Date, days = 0): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
}

/** Calls that count against the daily limit. Summaries and the connection test never do. */
export function callsToday(db: Db, now: Date = new Date()): number {
  return db
    .prepare(
      "select (select count(*) from ai_run where at >= @start and task not in ('summary','test')) + (select count(*) from maintenance_reservation where at >= @start)",
    )
    .pluck()
    .get({ start: localDay(now).toISOString() }) as number;
}

export function overDailyLimit(store: Store, now: Date = new Date()): boolean {
  const limit = readConfig(store.dataDir).ai.callsPerDay;
  return limit !== null && callsToday(store.db, now) >= limit;
}

/** The upkeep jobs that can't run now. */
export function blockedUpkeepKinds(store: Store, now: Date = new Date()): JobKind[] {
  const blocked =
    !upkeepOn(store.db) ||
    summariesPaused(store.db) ||
    claudeNotReadyUntil(store.db, now) !== null ||
    overDailyLimit(store, now);
  return blocked
    ? ["check_conflicts", "sort_memories"]
    : sortingOn(store.db)
      ? []
      : ["sort_memories"];
}
