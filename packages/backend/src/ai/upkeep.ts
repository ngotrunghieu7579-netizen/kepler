import { randomUUID } from "node:crypto";
import { readAiChoice, readConfig, writeAiConfig } from "../config.js";
import { setMeta } from "../db/meta.js";
import { type Store, writeTx } from "../db/open.js";
import { sortingOn, upkeepOn } from "../db/reviews.js";
import { KeplerError } from "../errors.js";
import { enqueue } from "../jobs/queue.js";

/** Turns upkeep on for the provider in use now, or off. */
export function setUpkeep(
  store: Store,
  on: boolean,
  autonomous = false,
  sorting = true,
  expectedProvider?: string,
): void {
  const provider = readConfig(store.dataDir).ai.provider;
  if (on && expectedProvider && expectedProvider !== provider)
    throw new KeplerError(
      "changed_elsewhere",
      "Provider changed. Review the current provider before enabling maintenance.",
    );
  writeAiConfig(store.dataDir, {
    upkeep: on ? provider : null,
    autonomous: on && autonomous,
    sorting: on && sorting,
    consentId: randomUUID(),
  });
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
  const sort = on && ai.sorting !== false;
  const changed = on !== upkeepOn(store.db);
  const sortChanged = sort !== sortingOn(store.db);
  if (!changed && !sortChanged) return false;
  writeTx(store, () => {
    const { db } = store;
    setMeta(db, "conflict_model", on ? "ai" : "off");
    setMeta(db, "ai_sorting", sort ? "on" : "off");
    if (sortChanged || !on) {
      db.prepare("delete from job where kind='sort_memories' and status='queued'").run();
      if (sort) enqueue(db, "sort_memories", {});
    }
    if (!changed) return;
    db.prepare("delete from job where kind='check_conflicts' and status='queued'").run();
    if (!on) return;
    const now = new Date().toISOString();
    db.prepare(`insert into job(kind,payload,status,priority,run_after,created_at,updated_at)
 select 'check_conflicts',json_object('memoryId',id),'queued',1,?,?,?
 from memory where archived=0 and kind!='session_summary'`).run(now, now, now);
  });
  return on;
}
