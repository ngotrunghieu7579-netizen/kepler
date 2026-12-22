// AI upkeep: conflict checks and sorting, the two jobs that send saved memories to a company. One
// switch for both. config.json holds the user's agreement; meta 'conflict_model' mirrors it, because
// the triggers that queue checks (0011) can only read the database.
import { readAiChoice, readConfig, writeAiConfig } from "../config.js";
import { setMeta } from "../db/meta.js";
import { type Store, writeTx } from "../db/open.js";
import { upkeepOn } from "../db/reviews.js";
import { enqueue } from "../jobs/queue.js";

/** Turns upkeep on for the provider in use now, or off. */
export function setUpkeep(store: Store, on: boolean): void {
  writeAiConfig(store.dataDir, { upkeep: on ? readConfig(store.dataDir).ai.provider : null });
  syncUpkeep(store);
}

/**
 * Makes the database agree with config.json: after a settings change, and when the host or a worker
 * starts (the file can be edited by hand). Turning on queues everything saved meanwhile; pairs that
 * were judged before are skipped by conflict_judged and cost nothing. True when it queued work.
 */
export function syncUpkeep(store: Store): boolean {
  const { ai, unreadable } = readAiChoice(store.dataDir);
  // A file that can't be read for a moment must not drop the queued work. Nothing is sent meanwhile.
  if (unreadable) return false;
  const on = ai.upkeep !== null;
  if (on === upkeepOn(store.db)) return false;
  writeTx(store, () => {
    const { db } = store;
    setMeta(db, "conflict_model", on ? "ai" : "off");
    db.exec(
      "delete from job where kind in ('check_conflicts','sort_memories') and status='queued'",
    );
    if (!on) return;
    const now = new Date().toISOString();
    db.prepare(`insert into job(kind,payload,status,priority,run_after,created_at,updated_at)
 select 'check_conflicts',json_object('memoryId',id),'queued',1,?,?,?
 from memory where archived=0 and kind!='session_summary'`).run(now, now, now);
    enqueue(db, "sort_memories", {});
  });
  return on;
}
