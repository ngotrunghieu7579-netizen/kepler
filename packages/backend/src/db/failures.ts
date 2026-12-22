// Failed approaches (issue #60): ordinary memories with memory.failed_why set. Plain reads, no zod,
// no ops. An approach that no longer applies is an archived memory; there is no second state.
import type { FailedApproach } from "../types.js";
import type { Db } from "./connection.js";

/** SQL that is true when the memory aliased `m` is a decision in force: neither it nor its project is archived. */
const liveDecision = (m: string): string =>
  `(${m}.kind = 'decision' and ${m}.archived = 0
    and not exists (select 1 from project dp where dp.id = ${m}.project_id and dp.archived = 1))`;

export function isLiveDecision(db: Db, id: string): boolean {
  return !!db.prepare(`select 1 from memory m where m.id = ? and ${liveDecision("m")}`).get(id);
}

/** What to show beside each of these memories that is marked as a failed approach. The rest are absent. */
export function failedApproaches(db: Db, ids: readonly string[]): Map<string, FailedApproach> {
  const out = new Map<string, FailedApproach>();
  if (ids.length === 0) return out;
  const list = JSON.stringify(ids);
  // The reason is the one given when it was archived, not that of a later change to it.
  const rows = db
    .prepare(
      `select m.id, m.failed_why as why, m.archived,
              (select v.reason from memory_version v
                where m.archived = 1 and v.memory_id = m.id and v.archived = 1
                  and not exists (select 1 from memory_version b where b.memory_id = v.memory_id
                                   and b.version = v.version - 1 and b.archived = 1)
                order by v.version desc limit 1) as reason
         from memory m
        where m.failed_why is not null and m.id in (select value from json_each(?))`,
    )
    .all(list) as { id: string; why: string; archived: 0 | 1; reason: string | null }[];
  for (const r of rows)
    out.set(r.id, {
      why: r.why,
      ...(r.archived ? { archived: true } : {}),
      ...(r.reason ? { archivedReason: r.reason } : {}),
      decisions: [],
    });
  if (out.size === 0) return out;
  const decisions = db
    .prepare(
      `select l.to_id, d.id, d.title from link l join memory d on d.id = l.from_id
        where l.kind = 'supports' and l.to_id in (select value from json_each(?))
          and ${liveDecision("d")}
        order by l.created_at desc, l.rowid desc`,
    )
    .all(list) as { to_id: string; id: string; title: string }[];
  for (const d of decisions) out.get(d.to_id)?.decisions.push({ id: d.id, title: d.title });
  return out;
}
