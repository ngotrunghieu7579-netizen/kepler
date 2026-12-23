// When a sorting run is asked for. The embed handler loads this: no AI here.
import type { Db } from "../db/connection.js";
import { eligible, sortingOn } from "../db/reviews.js";
import { enqueue } from "../jobs/queue.js";

/** Long enough for a burst of saves to become one call. */
const DELAY_MS = 10 * 60_000;

/** Queues one sorting run, a little later, when this memory is loose and there is somewhere to file it. */
export function queueLoose(db: Db, memoryId: string): void {
  if (!sortingOn(db)) return;
  const loose = db
    .prepare(
      `select 1 from memory m where m.id=? and ${eligible("m")}
 and not exists(select 1 from topic_member t where t.memory_id=m.id)
 and exists(select 1 from topic s where s.project_id is m.project_id)`,
    )
    .get(memoryId);
  if (loose)
    enqueue(db, "sort_memories", {}, { runAfter: new Date(Date.now() + DELAY_MS).toISOString() });
}

/** The rest of a backlog is due at once, even when a delayed run is already queued. */
export function queueRest(db: Db): void {
  if (!enqueue(db, "sort_memories", {}))
    db.prepare("update job set run_after=? where kind='sort_memories' and status='queued'").run(
      new Date().toISOString(),
    );
}
