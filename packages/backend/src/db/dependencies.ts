// "Dependency changed": a memory with a live depends_on link whose target has evolved since the
// link was recorded, and since the dependent's own newest version. Revisions never flag. A new
// version of the dependent, or memory_link re-stamping the link, clears it. Versions are ordered
// by memory_version.rowid, not created_at, so two writes in one millisecond still order.
// The one rule for the briefing, search, memory_get's note, the space and memory_trace.
// No zod: the session-start hook's briefing imports this.
import type { Db } from "./connection.js";
import { memoryFiles } from "./memory-files.js";

export interface ChangedDependency {
  /** The dependent memory. */
  id: string;
  /** The memory it depends on, which evolved. */
  target: string;
  /** The target's newest evolution since the link was recorded. */
  version: number;
}

/** Per dependent among `ids`, each depends_on target that evolved past the stamp and past it. */
export function changedDependencies(db: Db, ids: readonly string[]): ChangedDependency[] {
  if (ids.length === 0) return [];
  return db
    .prepare(
      `select l.from_id as id, l.to_id as target, max(t.version) as version
         from link l
         join memory_version t on t.memory_id = l.to_id and t.change = 'evolution'
        where l.kind = 'depends_on'
          and l.from_id in (select value from json_each(?))
          and t.version > coalesce((
                select json_extract(e.stamp, '$.version') from link_event e
                 where e.from_id = l.from_id and e.to_id = l.to_id and e.kind = 'depends_on'
                   and e.event = 'added'
                 order by e.id desc limit 1), 0)
          and t.rowid > (select max(d.rowid) from memory_version d where d.memory_id = l.from_id)
        group by l.from_id, l.to_id
        order by l.from_id, l.to_id`,
    )
    .all(JSON.stringify(ids)) as ChangedDependency[];
}

/** The memories to recheck: a memory or a file they rely on changed. */
export function dependencyChanged(db: Db, ids: readonly string[]): Set<string> {
  return new Set([
    ...changedDependencies(db, ids).map((r) => r.id),
    ...memoryFiles(db, ids).flatMap((f) => (f.changed ? f.memoryId : [])),
  ]);
}
