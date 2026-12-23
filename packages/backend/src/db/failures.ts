// Failed approaches (issue #60): ordinary memories with memory.failed_why set. Plain reads, no zod,
// no ops. An approach that no longer applies is an archived memory; there is no second state.
import type { FailedApproach, FailedMark } from "../types.js";
import type { Db } from "./connection.js";

/** The title of the memory aliased `m` as an agent reads it in a list of other claims. */
export const shownTitle = (m: string): string =>
  `case when ${m}.failed_why is null then ${m}.title else 'Failed approach: ' || ${m}.title end`;

/** The text to clip for it: a failure's reason rather than what was tried. */
export const shownBody = (m: string): string =>
  `case when ${m}.failed_why is null then ${m}.body else 'Why it failed: ' || ${m}.failed_why end`;

/** SQL that is true when the memory aliased `m` is a decision in force: neither it nor its project is archived. */
const liveDecision = (m: string): string =>
  `(${m}.kind = 'decision' and ${m}.archived = 0
    and not exists (select 1 from project dp where dp.id = ${m}.project_id and dp.archived = 1))`;

/** The mark for a link or reference to this memory; nothing when it is not a failed approach. */
export function failedMark(db: Db, id: string): { failed?: FailedMark } {
  const row = db
    .prepare("select archived from memory where id = ? and failed_why is not null")
    .get(id) as { archived: 0 | 1 } | undefined;
  return row ? { failed: row.archived ? "archived" : true } : {};
}

export function isLiveDecision(db: Db, id: string): boolean {
  return !!db.prepare(`select 1 from memory m where m.id = ? and ${liveDecision("m")}`).get(id);
}

/**
 * What to show beside each of these memories that is marked as a failed approach. The rest are
 * absent. With `within`, only decisions of that project or general ones are named.
 */
export function failedApproaches(
  db: Db,
  ids: readonly string[],
  within?: { projectId: string | null },
): Map<string, FailedApproach> {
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
          ${within ? "and (d.project_id is null or d.project_id is ?)" : ""}
        order by l.created_at desc, l.rowid desc`,
    )
    .all(list, ...(within ? [within.projectId] : [])) as {
    to_id: string;
    id: string;
    title: string;
  }[];
  for (const d of decisions) out.get(d.to_id)?.decisions.push({ id: d.id, title: d.title });
  return out;
}
