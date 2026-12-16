// "Dependency changed": a memory with a live depends_on link whose target has evolved since the
// link was recorded, and since the dependent's own newest version. Revisions never flag. A new
// version of the dependent, or memory_link re-stamping the link, clears it. Versions are ordered
// by memory_version.rowid, not created_at, so two writes in one millisecond still order.
// No zod: the session-start hook's briefing imports this.
import type { Db } from "./connection.js";

export function dependencyChanged(db: Db, ids: readonly string[]): Set<string> {
  if (ids.length === 0) return new Set();
  const rows = db
    .prepare(
      `select distinct l.from_id as id
       from link l
       where l.kind = 'depends_on'
         and l.from_id in (select value from json_each(?))
         and exists (
           select 1 from memory_version t
           where t.memory_id = l.to_id
             and t.change = 'evolution'
             and t.version > coalesce((
               select json_extract(e.stamp, '$.version') from link_event e
               where e.from_id = l.from_id and e.to_id = l.to_id and e.kind = 'depends_on'
                 and e.event = 'added'
               order by e.id desc limit 1), 0)
             and t.rowid > (select max(d.rowid) from memory_version d where d.memory_id = l.from_id)
         )`,
    )
    .all(JSON.stringify(ids)) as { id: string }[];
  return new Set(rows.map((r) => r.id));
}
